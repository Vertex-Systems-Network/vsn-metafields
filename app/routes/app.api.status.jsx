import { authenticate } from "../shopify.server";
import { PRO_PLAN, PLAN_BY_ID, planFromSubscriptions } from "../billing-config";
import { billingIsTest, billingReturnUrl } from "../billing-environment.server";
import { validateBillingConfirmation } from "../billing-client";

async function getActiveSubscriptions(admin, includeRecent = false) {
  const response = await admin.graphql(`
    #graphql
    query GetActiveSubscriptions {
      currentAppInstallation {
        ${includeRecent ? `allSubscriptions(first: 5, reverse: true, sortKey: CREATED_AT) {
          nodes { id name status test createdAt }
        }` : ""}
        activeSubscriptions {
          id
          name
          status
          test
          currentPeriodEnd
          trialDays
          lineItems {
            id
            plan {
              pricingDetails {
                __typename
                ... on AppRecurringPricing {
                  price {
                    amount
                    currencyCode
                  }
                  interval
                }
                ... on AppUsagePricing {
                  cappedAmount {
                    amount
                    currencyCode
                  }
                  terms
                }
              }
            }
          }
        }
      }
    }
  `);

  const json = await response.json();

  if (json?.errors?.length) {
    throw new Error(json.errors[0]?.message || "Subscription query failed.");
  }

  const subscriptions = json?.data?.currentAppInstallation?.activeSubscriptions;
  if (!Array.isArray(subscriptions))
    throw new Error("Could not verify the active subscription.");
  if (!includeRecent) return subscriptions;
  const recentSubscriptions = json.data.currentAppInstallation.allSubscriptions?.nodes;
  if (!Array.isArray(recentSubscriptions))
    throw new Error("Could not verify recent subscription requests.");
  return { subscriptions, recentSubscriptions };
}

async function isDevelopmentStore(admin) {
  const response = await admin.graphql(`#graphql
    query ShopPlan { shop { plan { partnerDevelopment } } }`);
  const json = await response.json();
  return json?.data?.shop?.plan?.partnerDevelopment === true;
}

// Once Shopify App Pricing is enabled in the Partner Dashboard, the Billing API
// rejects new charges; merchants then pick or cancel plans on Shopify's hosted page.
const isManagedPricingError = (error) =>
  /shopify app pricing|managed pricing/i.test(
    String(error?.message || error || ""),
  );

async function managedPricingUrl(admin, shop) {
  const response = await admin.graphql(`#graphql
    query AppHandle { currentAppInstallation { app { handle } } }`);
  const json = await response.json();
  const handle = json?.data?.currentAppInstallation?.app?.handle;
  const store = String(shop || "").replace(/\.myshopify\.com$/i, "");
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(handle || "") ||
      !/^[a-z0-9][a-z0-9-]*$/i.test(store))
    throw new Error("Could not open Shopify plan selection.");
  return `https://admin.shopify.com/store/${store}/charges/${handle}/pricing_plans`;
}

async function managedPricingResponse(admin, shop) {
  return Response.json(
    {
      ok: true,
      managed: true,
      confirmationUrl: validateBillingConfirmation(
        await managedPricingUrl(admin, shop),
      ),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

// ─── GET: fetch subscription status ───────────────────────────────────────────
export const loader = async ({ request }) => {
  const url = new URL(request.url);
  console.info(
    "[vsn-status-loader]",
    JSON.stringify({
      method: request.method,
      pathname: url.pathname,
      hasShop: url.searchParams.has("shop"),
      hasHost: url.searchParams.has("host"),
      hasIdToken: url.searchParams.has("id_token"),
    }),
  );

  let auth;
  try {
    auth = await authenticate.admin(request);
  } catch (error) {
    console.error(
      "[vsn-status-loader-auth-failed]",
      JSON.stringify({
        method: request.method,
        pathname: url.pathname,
        status: error instanceof Response ? error.status : undefined,
        errorKind:
          error instanceof Response
            ? "Response"
            : error instanceof Error
              ? "Error"
              : typeof error,
      }),
    );
    throw error;
  }

  const { admin, session } = auth;

  try {
    const { subscriptions: activeSubscriptions, recentSubscriptions } =
      await getActiveSubscriptions(admin, true);
    // Shopify's test flag describes how the subscription is billed, not whether
    // an already-active subscription grants app access. Existing demo/test-store
    // subscriptions must stay valid after a production hosting migration.
    const hasActivePlan = activeSubscriptions.some(
      (subscription) => subscription.status === "ACTIVE",
    );

    return Response.json({
      ok: true,
      shop: session.shop,
      hasActivePlan,
      subscriptions: activeSubscriptions,
      recentSubscriptions,
      plan: planFromSubscriptions(activeSubscriptions),
    });
  } catch (error) {
    if (error instanceof Response) {
      return Response.json(
        {
          ok: false,
          hasActivePlan: false,
          error: `Subscription query failed with status ${error.status}`,
        },
        { status: error.status },
      );
    }

    return Response.json(
      {
        ok: false,
        hasActivePlan: false,
        error: error?.message || "Subscription query failed.",
      },
      { status: 500 },
    );
  }
};

// ─── POST: create or cancel subscription ──────────────────────────────────────
export const action = async ({ request }) => {
  const url = new URL(request.url);
  const method = request.method.toUpperCase();

  if (method !== "POST") {
    return Response.json(
      { ok: false, error: "Method not allowed." },
      { status: 405, headers: { Allow: "POST" } },
    );
  }

  const formData = await request.formData();
  const actionType = formData.get("actionType");

  console.info(
    "[vsn-status-action]",
    JSON.stringify({
      method,
      pathname: url.pathname,
      actionType: String(actionType || ""),
      hasShop: url.searchParams.has("shop"),
      hasHost: url.searchParams.has("host"),
      hasIdToken: url.searchParams.has("id_token"),
    }),
  );

  if (actionType !== "create" && actionType !== "cancel") {
    return Response.json(
      { ok: false, error: "Unsupported billing action." },
      { status: 400 },
    );
  }

  let auth;
  try {
    auth = await authenticate.admin(request);
  } catch (error) {
    console.error(
      "[vsn-status-action-auth-failed]",
      JSON.stringify({
        method,
        pathname: url.pathname,
        actionType: String(actionType || ""),
        status: error instanceof Response ? error.status : undefined,
        errorKind:
          error instanceof Response
            ? "Response"
            : error instanceof Error
              ? "Error"
              : typeof error,
      }),
    );
    throw error;
  }

  const { admin, session } = auth;

  // ── CANCEL ──────────────────────────────────────────────────────────────────
  if (actionType === "cancel") {
    const id = formData.get("id");

    if (!id) {
      return Response.json(
        { ok: false, error: "Subscription ID is required." },
        { status: 400 },
      );
    }

    try {
      const activeSubscriptions = await getActiveSubscriptions(admin);
      const subscriptionToCancel = activeSubscriptions.find(
        (subscription) =>
          subscription.id === id && subscription.status === "ACTIVE",
      );

      if (!subscriptionToCancel) {
        return Response.json(
          { ok: false, error: "Active subscription not found." },
          { status: 404 },
        );
      }

      const res = await admin.graphql(
        `#graphql
				mutation CancelSubscription($id: ID!) {
					appSubscriptionCancel(id: $id, prorate: true) {
						userErrors {
							field
							message
						}
						appSubscription {
							id
							status
						}
					}
				}`,
        { variables: { id } }, // ✅ safe — no string interpolation
      );

      const data = await res.json();
      const errors = data?.errors?.length
        ? data.errors
        : (data?.data?.appSubscriptionCancel?.userErrors ?? []);

      if (errors.length > 0) {
        if (isManagedPricingError(errors[0].message))
          return managedPricingResponse(admin, session.shop);
        return Response.json(
          { ok: false, error: errors[0].message },
          { status: 400 },
        );
      }

      if (
        data?.data?.appSubscriptionCancel?.appSubscription?.id !== id ||
        data.data.appSubscriptionCancel.appSubscription.status !== "CANCELLED"
      ) {
        return Response.json(
          { ok: false, error: "Shopify did not confirm cancellation." },
          { status: 502 },
        );
      }
      return Response.json({
        ok: true,
        cancelled: true,
        subscription: data?.data?.appSubscriptionCancel?.appSubscription,
      });
    } catch (error) {
      if (isManagedPricingError(error)) {
        try {
          return await managedPricingResponse(admin, session.shop);
        } catch {
          // Fall through to the generic failure below.
        }
      }
      return Response.json(
        { ok: false, error: "Failed to cancel subscription." },
        { status: 500 },
      );
    }
  }

  // ── CREATE ──────────────────────────────────────────────────────────────────
  if (actionType === "create") {
    const plan = formData.get("plan") || PRO_PLAN.id;

    const planConfig = PLAN_BY_ID;

    const selectedPlan = planConfig[plan];

    if (!selectedPlan) {
      return Response.json(
        { ok: false, error: `Unknown plan: ${plan}` },
        { status: 400 },
      );
    }

    try {
      const returnUrl = billingReturnUrl(
        session.shop,
        process.env.SHOPIFY_API_KEY,
        selectedPlan.id,
      );
      // Partner and developer stores always get free test charges, including
      // Shopify App Review stores, while real merchant stores pay in production.
      const testBilling =
        billingIsTest(process.env) || (await isDevelopmentStore(admin));
      const activeSubscriptions = await getActiveSubscriptions(admin);
      const duplicateActivePlan = activeSubscriptions.find(
        (subscription) =>
          subscription.status === "ACTIVE" &&
          subscription.name === selectedPlan.name,
      );

      if (duplicateActivePlan) {
        return Response.json(
          {
            ok: false,
            error: "This plan is already active for the current shop.",
          },
          { status: 409 },
        );
      }

      const res = await admin.graphql(
        `#graphql
					mutation CreateSubscription(
					$name: String!
					$returnUrl: URL!
					$trialDays: Int
          $test: Boolean!
					$lineItems: [AppSubscriptionLineItemInput!]!
					) {
					appSubscriptionCreate(
						name: $name
						returnUrl: $returnUrl
						test: $test
						trialDays: $trialDays
						lineItems: $lineItems
					) {
						confirmationUrl
						appSubscription {
						id
						status
						}
						userErrors {
						field
						message
						}
					}
					}`,
        {
          variables: {
            name: selectedPlan.name,
            returnUrl,
            trialDays: activeSubscriptions.some(
              (subscription) => subscription.status === "ACTIVE",
            )
              ? 0
              : selectedPlan.trialDays,
            test: testBilling,
            lineItems: [
              {
                plan: {
                  appRecurringPricingDetails: {
                    price: {
                      amount: selectedPlan.amount,
                      currencyCode: selectedPlan.currencyCode,
                    },
                    interval: selectedPlan.interval,
                  },
                },
              },
            ],
          },
        },
      );

      const data = await res.json();
      const errors = data?.errors?.length
        ? data.errors
        : (data?.data?.appSubscriptionCreate?.userErrors ?? []);

      if (errors.length > 0) {
        if (isManagedPricingError(errors[0].message))
          return managedPricingResponse(admin, session.shop);
        return Response.json(
          { ok: false, error: errors[0].message },
          { status: 400 },
        );
      }

      const confirmationUrl =
        data?.data?.appSubscriptionCreate?.confirmationUrl;

      if (!confirmationUrl) {
        return Response.json(
          { ok: false, error: "No confirmation URL returned from Shopify." },
          { status: 500 },
        );
      }

      return Response.json(
        {
          ok: true,
          confirmationUrl: validateBillingConfirmation(confirmationUrl),
          test: testBilling,
        },
        { headers: { "Cache-Control": "no-store" } },
      );
    } catch (error) {
      if (isManagedPricingError(error)) {
        try {
          return await managedPricingResponse(admin, session.shop);
        } catch {
          // Fall through to the generic failure below.
        }
      }
      return Response.json(
        { ok: false, error: "Failed to create subscription." },
        { status: 500 },
      );
    }
  }

  return Response.json(
    { ok: false, error: "Unsupported billing action." },
    { status: 400 },
  );
};
