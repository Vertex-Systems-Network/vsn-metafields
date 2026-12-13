import { graph, parseValidations } from "./definitions.server.js";
import { encodeValue, editableValueType } from "./value-types.js";
import { verifyReferences } from "./metafield-values.server.js";
import { verifyMetaobjectEntryFingerprint } from "./metaobject-entry-fingerprint.js";

export function merchantMetaobjectType(type) {
  if (
    typeof type !== "string" ||
    !/^[a-z][a-z0-9_]{2,63}$/.test(type) ||
    type.startsWith("shopify") ||
    type.startsWith("app")
  )
    throw new RangeError(
      "Use a merchant-owned type of 3–64 lowercase letters, numbers or underscores. App and Shopify-owned types are read-only.",
    );
  return type;
}
export function metaobjectEditable(type) {
  try {
    merchantMetaobjectType(type);
    return true;
  } catch {
    return false;
  }
}
function checkedMetaobjectPage(connection, after, label, limit) {
  if (
    !Array.isArray(connection?.nodes) ||
    connection.nodes.length > limit ||
    typeof connection.pageInfo?.hasNextPage !== "boolean"
  )
    throw new Error(label + " unavailable.");
  const { hasNextPage, endCursor } = connection.pageInfo;
  if (hasNextPage && (
    typeof endCursor !== "string" || !endCursor.trim() ||
    endCursor === after || connection.nodes.length === 0
  ))
    throw new Error(label + " pagination did not advance.");
  return connection;
}
const isMetaobjectGid = (id, resource) =>
  typeof id === "string" && new RegExp("^gid://shopify/" + resource + "/[0-9]+$").test(id);

export async function listMetaobjectDefinitions(admin) {
  const definitions = [];
  const seenIds = new Set(), seenTypes = new Set(), seenCursors = new Set();
  let after = null;
  for (let page = 0; page < 100; page++) {
    const data = await graph(
      admin,
      `#graphql
      query MetaobjectManager($after: String) {
        metaobjectDefinitions(first:100,after:$after) {
          nodes { id name type description displayNameKey metaobjectsCount access { admin storefront } capabilities { publishable { enabled } } fieldDefinitions { key name required type { name } validations { name value } } }
          pageInfo { hasNextPage endCursor }
        }
      }`,
      { after },
    );
    const connection = checkedMetaobjectPage(data.metaobjectDefinitions, after, "Metaobject definitions", 100);
    for (const item of connection.nodes) {
      if (!isMetaobjectGid(item?.id, "MetaobjectDefinition") ||
          typeof item.type !== "string" || !item.type.trim() ||
          !Array.isArray(item.fieldDefinitions) ||
          seenIds.has(item.id) || seenTypes.has(item.type))
        throw new Error("Shopify returned an invalid or duplicate metaobject definition.");
      seenIds.add(item.id);
      seenTypes.add(item.type);
      definitions.push({ ...item, editable: metaobjectEditable(item.type) });
    }
    if (!connection.pageInfo.hasNextPage) return definitions;
    after = connection.pageInfo.endCursor;
    if (seenCursors.has(after))
      throw new Error("Metaobject definitions pagination did not advance.");
    seenCursors.add(after);
  }
  throw new Error("Metaobject definition pagination exceeded its limit.");
}
export async function listMetaobjectEntries(admin, type, after = null) {
  if (typeof type !== "string" || type.length > 255 || !type.trim())
    throw new RangeError("Select a metaobject definition.");
  if (after !== null && (typeof after !== "string" || !after.trim()))
    throw new RangeError("Invalid metaobject entry cursor.");
  const data = await graph(
    admin,
    `#graphql
    query MetaobjectEntries($type: String!, $after: String) {
      metaobjects(type:$type,first:20,after:$after) {
        nodes { id type handle displayName updatedAt capabilities { publishable { status } } fields { key value type } }
        pageInfo { hasNextPage endCursor }
      }
    }`,
    { type, after },
  );
  const connection = checkedMetaobjectPage(data.metaobjects, after, "Entries", 20);
  const seen = new Set();
  for (const item of connection.nodes) {
    if (!isMetaobjectGid(item?.id, "Metaobject") || item.type !== type ||
        typeof item.handle !== "string" || !item.handle.trim() ||
        !Array.isArray(item.fields) || seen.has(item.id))
      throw new Error("Shopify returned an invalid or duplicate metaobject entry.");
    seen.add(item.id);
  }
  return connection;
}
export async function readMetaobjectEntry(admin, id, type) {
  if (typeof id !== "string" || !/^gid:\/\/shopify\/Metaobject\/[0-9]+$/.test(id))
    throw new RangeError("Invalid metaobject entry.");
  const data = await graph(
    admin,
    `#graphql
    query SelectedMetaobject($id: ID!) { metaobject(id:$id) { id type handle updatedAt fields { key value type } capabilities { publishable { status } } } }`,
    { id },
  );
  if (data.metaobject?.id !== id || data.metaobject.type !== type)
    throw new RangeError("Entry not found for the selected definition.");
  return data.metaobject;
}
export async function createMetaobjectDefinition(admin, input, supportedTypes) {
  const type = merchantMetaobjectType(input.type),
    name = String(input.name || "").trim();
  if (!name || name.length > 255)
    throw new RangeError("Enter a definition name.");
  if (
    !Array.isArray(input.fields) ||
    input.fields.length < 1 ||
    input.fields.length > 25
  )
    throw new RangeError("Add 1–25 fields.");
  const keys = new Set();
  const fields = input.fields.map((item) => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new RangeError("Fields require unique keys, labels and supported types.");
    const typeInfo = supportedTypes.find((t) => t.name === item.type);
    if (
      typeof item.key !== "string" || !/^[a-z][a-z0-9_]{1,63}$/.test(item.key) ||
      keys.has(item.key) ||
      typeof item.name !== "string" || !item.name.trim() ||
      item.name.length > 255 ||
      !typeInfo ||
      !editableValueType(item.type)
    )
      throw new RangeError(
        "Fields require unique keys, labels and supported types.",
      );
    keys.add(item.key);
    return {
      key: item.key,
      name: item.name,
      type: item.type,
      required: item.required === true,
      validations: parseValidations(
        JSON.stringify(item.validations || []),
        typeInfo,
      ),
    };
  });
  const storefront = input.storefront || "NONE";
  if (!["NONE", "PUBLIC_READ"].includes(storefront))
    throw new RangeError("Invalid storefront access.");
  const data = await graph(
    admin,
    `#graphql
    mutation CreateMerchantMetaobjectDefinition($definition: MetaobjectDefinitionCreateInput!) {
      metaobjectDefinitionCreate(definition:$definition) { metaobjectDefinition { id type } userErrors { field message code } }
    }`,
    {
      definition: {
        name,
        type,
        description: String(input.description || "").slice(0, 2000),
        fieldDefinitions: fields,
        access: { storefront },
        capabilities: { publishable: { enabled: true } },
      },
    },
  );
  const payload = data.metaobjectDefinitionCreate;
  if (payload?.userErrors?.length)
    throw new RangeError(payload.userErrors[0].message);
  if (
    !payload?.metaobjectDefinition?.id ||
    payload.metaobjectDefinition.type !== type
  )
    throw new Error("Shopify did not confirm the definition identity.");
  return payload.metaobjectDefinition;
}
export async function updateMetaobjectDefinition(admin, definition, input) {
  merchantMetaobjectType(definition.type);
  const name = String(input.name || "").trim(),
    storefront = input.storefront || "NONE";
  if (
    !name ||
    name.length > 255 ||
    !["NONE", "PUBLIC_READ"].includes(storefront)
  )
    throw new RangeError("Enter a valid name and storefront access.");
  if (
    storefront === "PUBLIC_READ" &&
    definition.access?.storefront !== "PUBLIC_READ" &&
    input.confirmPublicAccess !==
      `PUBLIC_ACCESS:${definition.id}:${definition.type}`
  )
    throw new RangeError(
      "Confirm public access before changing this definition.",
    );
  const data = await graph(
    admin,
    `#graphql
    mutation UpdateMerchantMetaobjectDefinition($id: ID!, $definition: MetaobjectDefinitionUpdateInput!) {
      metaobjectDefinitionUpdate(id:$id,definition:$definition) { metaobjectDefinition { id type } userErrors { field message code } }
    }`,
    {
      id: definition.id,
      definition: {
        name,
        description: String(input.description || "").slice(0, 2000),
        access: { storefront },
      },
    },
  );
  const payload = data.metaobjectDefinitionUpdate;
  if (payload?.userErrors?.length)
    throw new RangeError(payload.userErrors[0].message);
  if (
    payload?.metaobjectDefinition?.id !== definition.id ||
    payload.metaobjectDefinition.type !== definition.type
  )
    throw new Error("Shopify did not confirm the definition update.");
  return payload.metaobjectDefinition;
}
export async function saveMetaobjectEntry(admin, definition, input) {
  merchantMetaobjectType(definition.type);
  if (input.id !== undefined && (typeof input.id !== "string" || !/^gid:\/\/shopify\/Metaobject\/[0-9]+$/.test(input.id)))
    throw new RangeError("Invalid metaobject entry.");
  const handle = typeof input.handle === "string" ? input.handle.trim() : "";
  if (!/^[a-z0-9][a-z0-9-]{0,127}$/.test(handle))
    throw new RangeError(
      "Enter a lowercase handle using letters, numbers and hyphens.",
    );
  const status = input.status === undefined ? "DRAFT" : input.status;
  if (!["DRAFT", "ACTIVE"].includes(status))
    throw new RangeError("Invalid publishing status.");
  if (status === "ACTIVE" && definition.capabilities?.publishable?.enabled !== true)
    throw new RangeError(
      "This definition does not support publishing. Enable the publishable capability before selecting Active.",
    );
  if (
    status === "ACTIVE" &&
    definition.access?.storefront === "PUBLIC_READ" &&
    input.confirmPublic !== `PUBLISH:${definition.type}:${handle}`
  )
    throw new RangeError("Confirm public publication of this entry.");
  if (
    !input.values ||
    typeof input.values !== "object" ||
    Array.isArray(input.values) ||
    Object.keys(input.values).some(
      (key) => !definition.fieldDefinitions.some((f) => f.key === key),
    )
  )
    throw new RangeError("Fields do not match the definition.");
  const fields = [];
  const cleared = [];
  for (const field of definition.fieldDefinitions) {
    const raw = Object.hasOwn(input.values, field.key) ? input.values[field.key] : undefined;
    if (raw === undefined) {
      if (!input.id && field.required)
        throw new RangeError(`${field.name} is required.`);
      continue; // Omitted fields are preserved during metadata/entry edits.
    }
    if (raw === "") {
      if (field.required) throw new RangeError(`${field.name} is required.`);
      if (input.id) {
        // Clear support is specific to the edited field's type, not to
        // unrelated omitted siblings (e.g. JSON/reference fields).
        if (!["single_line_text_field", "multi_line_text_field"].includes(field.type.name))
          throw new RangeError(
            "Clear optional non-text fields in Shopify’s native editor.",
          );
        cleared.push(field.key);
        // The fields patch clears this optional text while preserving all
        // omitted sibling values, including non-text fields.
        fields.push({ key: field.key, value: "" });
      }
      continue;
    }
    const value = encodeValue(field.type.name, raw, field.validations);
    await verifyReferences(admin, field.type.name, value);
    fields.push({ key: field.key, value });
  }
  if (!input.id && !fields.length && !cleared.length)
    throw new RangeError("Enter at least one field value.");
  const entry = {
    handle,
    ...(fields.length ? { fields } : {}),
    ...(definition.capabilities?.publishable?.enabled === true
      ? { capabilities: { publishable: { status } } }
      : {}),
  };
  let payload;
  if (input.id) {
    const existing = await readMetaobjectEntry(
      admin,
      input.id,
      definition.type,
    );
    if (!input.updatedAt || existing.updatedAt !== input.updatedAt)
      throw new RangeError("Entry changed. Reload before editing.");
    if (input.expectedDigest !== undefined)
      await verifyMetaobjectEntryFingerprint(existing, input.expectedDigest);
    // An explicit blank for an optional text field is a patch of that key.
    // Never switch to the full-replacement values input: it could erase
    // simultaneously updated siblings that were omitted by this client.
    const data = await graph(
      admin,
      `#graphql
      mutation UpdateMerchantMetaobject($id: ID!, $metaobject: MetaobjectUpdateInput!) {
        metaobjectUpdate(id:$id,metaobject:$metaobject) { metaobject { id type handle fields { key value } values capabilities { publishable { status } } } userErrors { field message code } }
      }`,
      { id: input.id, metaobject: entry },
    );
    payload = data.metaobjectUpdate;
  } else {
    const data = await graph(
      admin,
      `#graphql
      mutation CreateMerchantMetaobject($metaobject: MetaobjectCreateInput!) {
        metaobjectCreate(metaobject:$metaobject) { metaobject { id type handle fields { key value } capabilities { publishable { status } } } userErrors { field message code } }
      }`,
      { metaobject: { ...entry, type: definition.type } },
    );
    payload = data.metaobjectCreate;
  }
  if (payload?.userErrors?.length)
    throw new RangeError(payload.userErrors[0].message);
  const saved = payload?.metaobject;
  if (
    typeof saved?.id !== "string" || !/^gid:\/\/shopify\/Metaobject\/[0-9]+$/.test(saved.id) ||
    saved.type !== definition.type ||
    saved.handle !== handle ||
    (input.id && saved.id !== input.id) ||
    fields.filter((field) => !cleared.includes(field.key)).some(
      (field) =>
        !saved.fields?.some(
          (f) => f.key === field.key && f.value === field.value,
        ),
    ) ||
    cleared.some(
      (key) =>
        !saved.fields?.some(
          (field) => field.key === key && field.value == null,
        ),
    )
  )
    throw new Error("Shopify did not confirm the entry and field values.");
  if (entry.capabilities && saved.capabilities?.publishable?.status !== status)
    throw new Error("Shopify did not confirm the requested publishing status. Reload the entry before retrying.");
  return saved;
}
export async function removeMetaobjectEntry(admin, definition, input) {
  merchantMetaobjectType(definition.type);
  const entry = await readMetaobjectEntry(admin, input.id, definition.type);
  if (
    input.confirm !== `DELETE_ENTRY:${entry.id}:${entry.handle}` ||
    input.updatedAt !== entry.updatedAt
  )
    throw new RangeError(
      "Reload and confirm the selected entry deletion. References may become empty.",
    );
  if (input.expectedDigest !== undefined)
    await verifyMetaobjectEntryFingerprint(entry, input.expectedDigest);
  const data = await graph(
    admin,
    `#graphql
    mutation DeleteMerchantMetaobject($id: ID!) { metaobjectDelete(id:$id) { deletedId userErrors { field message code } } }`,
    { id: entry.id },
  );
  if (data.metaobjectDelete?.userErrors?.length)
    throw new RangeError(data.metaobjectDelete.userErrors[0].message);
  if (data.metaobjectDelete?.deletedId !== entry.id)
    throw new Error("Entry deletion was not confirmed.");
}
export async function readEmptyMetaobjectDefinition(admin, definition) {
  merchantMetaobjectType(definition.type);
  if (!/^gid:\/\/shopify\/MetaobjectDefinition\/[0-9]+$/.test(definition.id))
    throw new RangeError("Invalid metaobject definition.");
  const data = await graph(
    admin,
    `#graphql
    query MetaobjectDefinitionRemovalState($id: ID!) {
      metaobjectDefinition(id: $id) {
        id type metaobjects(first: 1) { nodes { id } pageInfo { hasNextPage } }
      }
    }`,
    { id: definition.id },
  );
  const current = data.metaobjectDefinition;
  const entries = current?.metaobjects;
  if (
    current?.id !== definition.id ||
    current?.type !== definition.type ||
    !Array.isArray(entries?.nodes) ||
    typeof entries.pageInfo?.hasNextPage !== "boolean"
  )
    throw new RangeError(
      "Could not verify the selected definition's current entries.",
    );
  if (entries.nodes.length || entries.pageInfo.hasNextPage)
    throw new RangeError("Definition still contains entries.");
  const byType = await listMetaobjectEntries(admin, definition.type);
  if (typeof byType.pageInfo.hasNextPage !== "boolean")
    throw new RangeError(
      "Could not verify the selected type's current entries.",
    );
  if (byType.nodes.length || byType.pageInfo.hasNextPage)
    throw new RangeError("Definition still contains entries.");
  return definition;
}
export async function removeEmptyMetaobjectDefinition(
  admin,
  definition,
  confirm,
) {
  merchantMetaobjectType(definition.type);
  if (confirm !== `DELETE_EMPTY_DEFINITION:${definition.id}:${definition.type}`)
    throw new RangeError(
      "Only confirmed empty definitions can be removed. Remove selected entries first.",
    );
  // Counts can disagree with actual collections after a confirmed deletion.
  // Verify identity-bound and type-bound collections before any mutation.
  await readEmptyMetaobjectDefinition(admin, definition);
  const data = await graph(
    admin,
    `#graphql
    mutation DeleteEmptyMetaobjectDefinition($id: ID!) { metaobjectDefinitionDelete(id:$id) { deletedId userErrors { field message code } } }`,
    { id: definition.id },
  );
  if (data.metaobjectDefinitionDelete?.userErrors?.length)
    throw new RangeError(data.metaobjectDefinitionDelete.userErrors[0].message);
  if (data.metaobjectDefinitionDelete?.deletedId !== definition.id)
    throw new Error("Definition deletion was not confirmed.");
}
