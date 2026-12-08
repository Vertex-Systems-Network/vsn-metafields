import { authenticate } from "../shopify.server";
import { hasActivePlan } from "../active-plan.server";
import { graph } from "../definitions.server";
import {
  getPlanEntitlement,
  assertPlanCount,
  assertListValue,
  assertPlanFeature,
} from "../plan-limits.server";
import {
  listMetaobjectDefinitions,
  listMetaobjectEntries,
  readMetaobjectEntry,
  createMetaobjectDefinition,
  updateMetaobjectDefinition,
  saveMetaobjectEntry,
  removeMetaobjectEntry,
  removeEmptyMetaobjectDefinition,
} from "../metaobjects.server";
import { withMetaobjectEntryLock } from "../metaobject-entry-lock.server";
import { assertExpectedEntryFingerprint } from "../metaobject-entry-fingerprint";
import {
  featureJson,
  featureError,
  boundedJson,
} from "../feature-request.server";

export const loader = async ({ request }) => {
  const { admin } = await authenticate.admin(request);
  const params = new URL(request.url).searchParams;
  const pageIdentity = params.has("pageRequest") && !params.has("entryId")
    ? { type: params.get("type"), after: params.get("after"), pageRequest: params.get("pageRequest") }
    : null;
  try {
    if (pageIdentity && (!pageIdentity.type || !/^\d{1,16}$/.test(pageIdentity.pageRequest)))
      throw new RangeError("Invalid entries page request.");
    if (!(await hasActivePlan(admin)))
      return featureJson(
        { ok: false, error: "An active plan is required.", ...pageIdentity },
        403,
      );
    if (params.get("entryId")) {
      const type = params.get("type");
      const refresh = params.get("refresh");
      if (!type || !/^\d+$/.test(refresh || ""))
        throw new RangeError("Select an entry to reload.");
      return featureJson({
        ok: true,
        type,
        refresh,
        entry: await readMetaobjectEntry(admin, params.get("entryId"), type),
      });
    }
    if (params.get("type"))
      return featureJson({
        ok: true,
        type: params.get("type"),
        ...pageIdentity,
        ...(await listMetaobjectEntries(
          admin,
          params.get("type"),
          params.get("after"),
        )),
      });
    const plan = await getPlanEntitlement(admin);
    const definitions = await listMetaobjectDefinitions(admin);
    const data = await graph(
      admin,
      `#graphql
      query MetaobjectFieldTypes { metafieldDefinitionTypes { name supportedValidations { name type } } }`,
    );
    return featureJson({
      ok: true,
      definitions,
      types: data.metafieldDefinitionTypes,
      plan,
    });
  } catch (error) {
    const response = featureError(error);
    if (!pageIdentity) return response;
    return featureJson({ ...(await response.json()), ...pageIdentity }, response.status);
  }
};
export const action = async ({ request }) => {
  const { admin, session } = await authenticate.admin(request);
  if (request.method !== "POST")
    return featureJson({ ok: false, error: "Use POST." }, 405);
  try {
    const plan = await getPlanEntitlement(admin);
    const input = await boundedJson(request);
    let saved;
    if (input.action === "createDefinition") {
      if (input.storefront === "PUBLIC_READ")
        assertPlanFeature(
          plan,
          "publicMetaobjects",
          "Public metaobject access",
        );
      assertPlanCount(
        plan,
        "metaobjectFields",
        input.fields?.length,
        "fields per new metaobject definition",
      );
      const data = await graph(
        admin,
        `#graphql
        query MetaobjectCreateFieldTypes { metafieldDefinitionTypes { name supportedValidations { name type } } }`,
      );
      saved = await createMetaobjectDefinition(
        admin,
        input,
        data.metafieldDefinitionTypes,
      );
    } else {
      const definition = (await listMetaobjectDefinitions(admin)).find(
        (d) => d.id === input.definitionId && d.type === input.type,
      );
      if (!definition || !definition.editable)
        throw new RangeError("Editable merchant-owned definition not found.");
      if (input.action === "updateDefinition") {
        if (
          input.storefront === "PUBLIC_READ" &&
          definition.access?.storefront !== "PUBLIC_READ"
        )
          assertPlanFeature(
            plan,
            "publicMetaobjects",
            "Enabling public metaobject access",
          );
        saved = await updateMetaobjectDefinition(admin, definition, input);
      } else if (input.action === "saveEntry") {
        if (
          definition.access?.storefront === "PUBLIC_READ" &&
          (input.status === "ACTIVE" ||
            !definition.capabilities?.publishable?.enabled)
        )
          assertPlanFeature(
            plan,
            "publicMetaobjects",
            "Saving published public metaobject entries",
          );
        if (!input.values || typeof input.values !== "object" || Array.isArray(input.values))
          throw new RangeError("Fields do not match the definition.");
        for (const field of definition.fieldDefinitions) {
          if (
            Object.hasOwn(input.values, field.key) &&
            input.values[field.key] !== undefined &&
            input.values[field.key] !== ""
          )
            assertListValue(plan, field.type.name, input.values[field.key]);
        }
        if (input.id) assertExpectedEntryFingerprint(input.expectedDigest);
        saved = input.id
          ? await withMetaobjectEntryLock(
              session?.shop,
              input.id,
              () => saveMetaobjectEntry(admin, definition, input),
            )
          : await saveMetaobjectEntry(admin, definition, input);
      } else if (input.action === "deleteEntry") {
        assertExpectedEntryFingerprint(input.expectedDigest);
        await withMetaobjectEntryLock(
          session?.shop,
          input.id,
          () => removeMetaobjectEntry(admin, definition, input),
        );
      } else if (input.action === "deleteDefinition")
        await removeEmptyMetaobjectDefinition(admin, definition, input.confirm);
      else throw new RangeError("Unsupported metaobject action.");
    }
    return featureJson({
      ok: true,
      success: true,
      type: input.type,
      saved,
      message: "Metaobject action confirmed.",
    });
  } catch (error) {
    return featureError(error);
  }
};
