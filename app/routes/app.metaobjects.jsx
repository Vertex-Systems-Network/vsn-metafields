import ActionButton from "../components/ActionButton";
import { useEffect, useState, useCallback, useRef } from "react";
import { Link, useFetcher, useLocation } from "react-router";
import TypedValueInput from "../components/TypedValueInput";
import { editableValueType } from "../value-types";
import { PageIntro, HelpLink } from "../components/Workspace";
import { LoadingState } from "../components/LoadingState";
import SearchableSelect from "../components/SearchableSelect";
import ValidationEditor from "../components/ValidationEditor";
import { fieldTypeOption } from "../field-presentation";
import { entryValuesForSave, metaobjectEntryLabel } from "../metaobject-entry-values";
import { metaobjectEntryFingerprint } from "../metaobject-entry-fingerprint";
import { metaobjectApiUrl, metaobjectPageMatches, nextMetaobjectPage, metaobjectPageParams, createMetaobjectSubmissionGate } from "../metaobject-workspace";
const initialField = () => ({
  key: "title",
  name: "Title",
  type: "single_line_text_field",
  required: true,
  validations: [],
});
export default function Metaobjects() {
  const catalog = useFetcher(),
    entries = useFetcher(),
    mutation = useFetcher(),
    references = useFetcher(),
    freshEntry = useFetcher(),
    location = useLocation();
  const [definitionId, setDefinitionId] = useState(""),
    [name, setName] = useState(""),
    [type, setType] = useState(""),
    [description, setDescription] = useState(""),
    [storefront, setStorefront] = useState("NONE"),
    [fields, setFields] = useState([initialField()]);
  const [editing, setEditing] = useState(null),
    [handle, setHandle] = useState(""),
    [values, setValues] = useState({}),
    [status, setStatus] = useState("DRAFT"),
    [publicConfirm, setPublicConfirm] = useState(false),
    [refreshTarget, setRefreshTarget] = useState(null);
  const [mutationAction, setMutationAction] = useState("");
  const handledMutation = useRef(null);
  const [page, setPage] = useState(null);
  const pageRef = useRef(null), pageSequence = useRef(0);
  const [preparing, setPreparing] = useState(false);
  const [submissionError, setSubmissionError] = useState("");
  const submissionGate = useRef(null);
  if (!submissionGate.current) submissionGate.current = createMetaobjectSubmissionGate();
  const url = useCallback(
    (params = {}) => metaobjectApiUrl(location.search, params),
    [location.search],
  );
  const load = catalog.load,
    loadEntries = entries.load;
  const definitions = Array.isArray(catalog.data?.definitions)
      ? catalog.data.definitions
      : [],
    definition = definitions.find((d) => d.id === definitionId);
  const types = (
    Array.isArray(catalog.data?.types) ? catalog.data.types : []
  ).filter((t) => editableValueType(t.name));
  useEffect(() => {
    load(url());
  }, [load, url]);
  const selectedType = definition?.type;
  const requestPage = useCallback((type, intent = "first", response) => {
    const target = nextMetaobjectPage(pageRef.current, type, intent, response, String(++pageSequence.current));
    if (!target) return;
    pageRef.current = target;
    setPage(target);
    loadEntries(url(metaobjectPageParams(target)));
  }, [loadEntries, url]);
  useEffect(() => {
    if (selectedType) requestPage(selectedType);
    else {
      pageRef.current = null;
      setPage(null);
    }
  }, [selectedType, requestPage]);
  useEffect(() => {
    if (mutation.state !== "idle" || !mutation.data?.success ||
        handledMutation.current === mutation.data) return;
    handledMutation.current = mutation.data;
    const saved = mutation.data.saved;
    if (mutationAction === "createDefinition" &&
        /^gid:\/\/shopify\/MetaobjectDefinition\/[0-9]+$/.test(saved?.id || "") &&
        saved.type === mutation.data.type) {
      // Select only the provider-confirmed newly created definition.
      setDefinitionId(saved.id);
      setType("");
      setFields([initialField()]);
    }
    if (mutationAction === "deleteDefinition") {
      setDefinitionId("");
      setName("");
      setType("");
      setDescription("");
      setStorefront("NONE");
      setFields([initialField()]);
    }
    if (["saveEntry", "deleteEntry"].includes(mutationAction) &&
        selectedType === mutation.data.type) {
      requestPage(selectedType);
    }
    load(url());
    setEditing(null);
    setValues({});
    setHandle("");
    // Every new reusable entry starts as a private draft.
    setStatus("DRAFT");
    setPublicConfirm(false);
  }, [mutation.state, mutation.data, mutationAction, selectedType, load, requestPage, url]);
  useEffect(() => {
    const entry = freshEntry.data?.entry;
    if (
      !refreshTarget ||
      !freshEntry.data?.ok ||
      freshEntry.data.refresh !== refreshTarget.refresh ||
      freshEntry.data.type !== refreshTarget.type ||
      definition?.type !== refreshTarget.type ||
      editing?.id !== refreshTarget.id ||
      entry?.id !== refreshTarget.id
    )
      return;
    mutation.reset();
    setEditing(entry);
    setHandle(entry.handle);
    setValues(
      Object.fromEntries(
        entry.fields.map((field) => [field.key, field.value || ""]),
      ),
    );
    setStatus(entry.capabilities?.publishable?.status || "DRAFT");
    setPublicConfirm(false);
    setRefreshTarget(null);
    requestPage(refreshTarget.type);
  }, [
    freshEntry.data,
    refreshTarget,
    definition,
    editing,
    mutation,
    requestPage,
  ]);
  const busy = preparing || mutation.state !== "idle",
    ready = catalog.state === "idle" && catalog.data?.ok;
  const definitionLocked = busy || !ready || Boolean(definitionId && !definition?.editable);
  const entryLocked = definitionLocked || freshEntry.state !== "idle";
  const submit = async (input, snapshot) => {
    if (busy || !ready || submissionGate.current.active) return;
    setSubmissionError("");
    setMutationAction(input.action);
    setPreparing(true);
    mutation.reset();
    try {
      await submissionGate.current.run(
        async () => ({
          ...input,
          ...(snapshot ? { expectedDigest: await metaobjectEntryFingerprint(snapshot) } : {}),
        }),
        (prepared) => mutation.submit(prepared, {
          method: "post",
          encType: "application/json",
          action: url(),
        }),
      );
    } catch {
      setSubmissionError("Could not prepare or confirm the request. Reload the entry before retrying.");
    } finally {
      setPreparing(false);
    }
  };
  const updateField = (index, key, value) =>
    setFields((current) =>
      current.map((f, i) =>
        i === index
          ? {
              ...f,
              [key]: value,
              ...(key === "type" ? { validations: [] } : {}),
            }
          : f,
      ),
    );
  const select = (id) => {
    if (busy || !ready || submissionGate.current.active) return;
    setSubmissionError("");
    pageRef.current = null;
    setPage(null);
    mutation.reset();
    freshEntry.reset();
    setRefreshTarget(null);
    setDefinitionId(id);
    setEditing(null);
    setHandle("");
    setValues({});
    setStatus("DRAFT");
    setPublicConfirm(false);
    const d = definitions.find((item) => item.id === id);
    setName(d?.name || "");
    setDescription(d?.description || "");
    setStorefront(d?.access?.storefront || "NONE");
    if (!d) {
      setType("");
      setFields([initialField()]);
    }
  };
  const selectedPage = page?.type === selectedType ? page : null;
  const pageCurrent = Boolean(selectedPage && entries.state === "idle" &&
    metaobjectPageMatches(selectedPage, entries.data));
  const pageReady = pageCurrent && entries.data?.ok === true && Array.isArray(entries.data.nodes);
  const selectedEntries = pageReady ? entries.data.nodes : [];
  const pageError = pageCurrent && entries.data?.ok === false ? entries.data.error : "";
  const nextPageAvailable = pageReady && Boolean(nextMetaobjectPage(selectedPage, selectedType, "next", entries.data, "0"));
  const pageLoading = !selectedPage || entries.state !== "idle";
  // Until the plan loads, allow no new fields rather than guessing a tier.
  const fieldLimit = catalog.data?.plan?.limits?.metaobjectFields ?? 0;
  const canPublish = catalog.data?.plan?.features?.publicMetaobjects === true;
  const mutationNotice = submissionError ? (
    <s-banner tone="critical">{submissionError}</s-banner>
  ) : !busy && mutation.data?.error ? (
    <s-banner tone="critical">{mutation.data.error}</s-banner>
  ) : !busy && mutation.data?.success ? (
    <s-banner tone="success">{mutation.data.message}</s-banner>
  ) : null;
  return (
    <s-page inline-size="large" heading="Reusable metaobjects">
      <PageIntro
        eyebrow="Reusable content"
        title="Build once. Use across your store."
        description="Turn size guides, ingredients, FAQs and product stories into structured content you can reuse."
      >
        <HelpLink topic="metaobjects">Metaobjects guide</HelpLink>
      </PageIntro>
      {!catalog.data && (
        <LoadingState
          label="Loading your definitions and field types…"
          skeleton
        />
      )}
      {catalog.data?.error && (
        <div className="vsn-notice error" role="alert">
          {catalog.data.error}{" "}
          <ActionButton disabled={busy || catalog.state !== "idle"} onClick={() => load(url())}>Retry definitions</ActionButton>
          <HelpLink topic="recovery">Troubleshooting</HelpLink>
        </div>
      )}
      {ready && !definitions.length && (
        <div className="vsn-empty">
          <h3>Your first reusable content collection</h3>
          <p>
            Create a definition below, then add entries. For example, a Size
            guide with Title, Size and Fit notes.
          </p>
          <HelpLink topic="metaobjects">See the step-by-step guide</HelpLink>
        </div>
      )}
      <s-section heading="Definition">
        {ready && !canPublish && (
          <div className="vsn-notice warning">
            Your plan includes private draft metaobjects. Premium unlocks public
            access and saving Active public entries.{" "}
            <HelpLink topic="plans">Compare Premium features</HelpLink>
          </div>
        )}
        <s-select
          label="Definition"
          value={definitionId}
          disabled={busy || !ready}
          onInput={(e) => select(e.target.value)}
        >
          <s-option value="">Create a definition</s-option>
          {definitions.map((d) => (
            <s-option key={d.id} value={d.id}>
              {d.name} ({d.type}){d.editable ? "" : " · read only"}
            </s-option>
          ))}
        </s-select>
        <s-text-field
          label="Name"
            disabled={definitionLocked}
          value={name}
          onInput={(e) => setName(e.target.value)}
        />
        {!definition && (
          <s-text-field
            label="Merchant-owned type"
            disabled={definitionLocked}
            value={type}
            onInput={(e) => setType(e.target.value)}
          />
        )}
        <s-text-area
          label="Description"
            disabled={definitionLocked}
          value={description}
          onInput={(e) => setDescription(e.target.value)}
        />
        <s-select
          label="Storefront access"
            disabled={definitionLocked}
          value={storefront}
          onInput={(e) => setStorefront(e.target.value)}
        >
          <s-option value="NONE">Private</s-option>
          <s-option
            value="PUBLIC_READ"
            disabled={
              !canPublish && definition?.access?.storefront !== "PUBLIC_READ"
            }
          >
            Public API access {!canPublish ? "· Premium" : ""}
          </s-option>
        </s-select>
        {!definition && (
          <>
            <s-text>
              {fields.length} / {fieldLimit} fields in this definition. Type and
              key stay fixed after creation.
            </s-text>
            {fields.map((field, index) => (
              <s-box key={index} padding="base" borderWidth="base">
                <s-text-field
                  label={`Field ${index + 1} key`}
                  disabled={definitionLocked}
                  value={field.key}
                  onInput={(e) => updateField(index, "key", e.target.value)}
                />
                <s-text-field
                  label={`Field ${index + 1} label`}
                  disabled={definitionLocked}
                  value={field.name}
                  onInput={(e) => updateField(index, "name", e.target.value)}
                />
                <SearchableSelect
                  label="Field type"
                  disabled={definitionLocked}
                  value={field.type}
                  onChange={(value) => updateField(index, "type", value)}
                  options={types.map(fieldTypeOption)}
                />
                <s-checkbox
                  label="Required"
                  disabled={definitionLocked}
                  checked={field.required}
                  onChange={(e) =>
                    updateField(index, "required", e.target.checked)
                  }
                />
                <ValidationEditor
                  type={field.type}
                  supported={
                    types.find((t) => t.name === field.type)
                      ?.supportedValidations || []
                  }
                  value={
                    typeof field.validations === "string"
                      ? field.validations
                      : JSON.stringify(field.validations)
                  }
                  onChange={(value) => updateField(index, "validations", value)}
                  disabled={definitionLocked}
                />
                <div className="vsn-action-row">
                  <ActionButton
                    disabled={fields.length === 1 || definitionLocked}
                    onClick={() =>
                      setFields((f) => f.filter((_, i) => i !== index))
                    }
                  >
                    Remove field
                  </ActionButton>
                </div>
              </s-box>
            ))}
            <div className="vsn-action-row">
              <ActionButton
                disabled={fields.length >= fieldLimit || definitionLocked}
                onClick={() =>
                  setFields((f) => {
                    let next = 1;
                    while (f.some((field) => field.key === `field_${next}`))
                      next++;
                    return [
                      ...f,
                      {
                        ...initialField(),
                        key: `field_${next}`,
                        name: `Field ${next}`,
                        required: false,
                      },
                    ];
                  })
                }
              >
                Add field
              </ActionButton>
            </div>
          </>
        )}
        <ActionButton
          variant="primary"
          loading={busy}
          disabled={definitionLocked}
          onClick={() => {
            if (definition) {
              const widening =
                storefront === "PUBLIC_READ" &&
                definition.access?.storefront !== "PUBLIC_READ";
              if (
                widening &&
                !window.confirm(
                  "Enable public access for this definition’s existing active entries? Review their content first.",
                )
              )
                return;
              submit({
                action: "updateDefinition",
                definitionId,
                type: definition.type,
                name,
                description,
                storefront,
                confirmPublicAccess: widening
                  ? `PUBLIC_ACCESS:${definition.id}:${definition.type}`
                  : "",
              });
            } else {
              let parsed;
              try {
                parsed = fields.map((f) => ({
                  ...f,
                  validations:
                    typeof f.validations === "string"
                      ? JSON.parse(f.validations)
                      : f.validations,
                }));
              } catch {
                window.alert("Enter valid validations JSON.");
                return;
              }
              submit({
                action: "createDefinition",
                name,
                type,
                description,
                storefront,
                fields: parsed,
              });
            }
          }}
        >
          {definition ? "Save metadata" : "Create definition"}
        </ActionButton>
        {definition && (
          <>
            <s-text>
              Shopify reports {definition.metaobjectsCount} entries. Removal
              checks current entries again. Type/key changes and destructive
              field migrations use Shopify’s native editor.
            </s-text>
            <ActionButton
              tone="critical"
              disabled={definitionLocked}
              onClick={() => {
                if (
                  window.confirm(`Remove empty definition ${definition.type}?`)
                )
                  submit({
                    action: "deleteDefinition",
                    definitionId,
                    type: definition.type,
                    confirm: `DELETE_EMPTY_DEFINITION:${definitionId}:${definition.type}`,
                  });
              }}
            >
              Check and remove empty definition
            </ActionButton>
          </>
        )}
        {["createDefinition", "updateDefinition", "deleteDefinition"].includes(mutationAction) && mutationNotice}
      </s-section>
      {definition && (
        <s-section
          id="entry-editor"
          heading={editing ? "Edit entry" : "Create an entry"}
        >
          <s-text-field
            label="Handle"
          disabled={entryLocked}
            value={handle}
            onInput={(e) => {
              setHandle(e.target.value);
              setPublicConfirm(false);
            }}
          />
          {definition.fieldDefinitions.map((field) => (
            <s-box key={`${definitionId}:${field.key}`} padding="base">
              <s-heading>
                {field.name}
                {field.required ? " *" : ""}
              </s-heading>
              <TypedValueInput
                disabled={entryLocked}
                referencesLoading={references.state !== "idle"}
                type={field.type.name}
                validations={field.validations || []}
                value={Object.hasOwn(values, field.key) ? values[field.key] : ""}
                onChange={(value) =>
                  setValues((v) => ({ ...v, [field.key]: value }))
                }
                references={
                  references.state === "idle" && references.data?.ok && references.data?.type ===
                  field.type.name.replace(/^list\./, "")
                    ? references.data.references || []
                    : []
                }
                onFindReferences={(refType, search) => {
                  const p = new URLSearchParams(location.search);
                  p.set("type", refType);
                  p.set("search", search);
                  references.load(`/app/api/references?${p}`);
                }}
              />
            </s-box>
          ))}
          {definition.capabilities?.publishable?.enabled && (
            <s-select
              label="Publish status"
              disabled={entryLocked}
              value={status}
              onInput={(e) => {
                setStatus(e.target.value);
                setPublicConfirm(false);
              }}
            >
              <s-option value="DRAFT">Draft</s-option>
              <s-option
                value="ACTIVE"
                disabled={
                  !canPublish && definition.access?.storefront === "PUBLIC_READ"
                }
              >
                Active{" "}
                {definition.access?.storefront === "PUBLIC_READ" && !canPublish
                  ? "· Premium"
                  : ""}
              </s-option>
            </s-select>
          )}
          {status === "ACTIVE" &&
            definition.access?.storefront === "PUBLIC_READ" && (
              <s-checkbox
                label="Publish this entry as public content"
                disabled={entryLocked}
                checked={publicConfirm}
                onChange={(e) => setPublicConfirm(e.target.checked)}
              />
            )}
          <ActionButton
            variant="primary"
            loading={busy}
            disabled={
              entryLocked ||
              (definition.access?.storefront === "PUBLIC_READ" &&
                (status === "ACTIVE" ||
                  !definition.capabilities?.publishable?.enabled) &&
                !canPublish) ||
              (status === "ACTIVE" &&
                definition.access?.storefront === "PUBLIC_READ" &&
                !publicConfirm)
            }
            onClick={() => {
              submit({
                action: "saveEntry",
                definitionId,
                type: definition.type,
                id: editing?.id,
                updatedAt: editing?.updatedAt,
                handle,
                values: entryValuesForSave(editing, values),
                status,
                confirmPublic: publicConfirm
                  ? `PUBLISH:${definition.type}:${handle}`
                  : "",
              }, editing);
            }}
          >
            Save entry
          </ActionButton>
          {mutationAction === "saveEntry" && mutationNotice}
          {editing && (
            <s-text>
              Reload entry discards unsaved edits and fetches Shopify’s latest
              values.
            </s-text>
          )}
          {editing && (
            <ActionButton
              loading={freshEntry.state !== "idle"}
              disabled={busy || freshEntry.state !== "idle"}
              onClick={() => {
                if (busy || submissionGate.current.active) return;
                setSubmissionError("");
                const refresh = String(Date.now());
                setRefreshTarget({
                  id: editing.id,
                  type: definition.type,
                  refresh,
                });
                freshEntry.reset();
                freshEntry.load(
                  url({ type: definition.type, entryId: editing.id, refresh }),
                );
              }}
            >
              Reload entry
            </ActionButton>
          )}
          {editing && (
            <ActionButton
              disabled={busy || freshEntry.state !== "idle"}
              onClick={() => {
                if (busy || submissionGate.current.active) return;
                setSubmissionError("");
                mutation.reset();
                freshEntry.reset();
                setRefreshTarget(null);
                setEditing(null);
                setValues({});
                setHandle("");
                setStatus("DRAFT");
                setPublicConfirm(false);
              }}
            >
              Cancel edit
            </ActionButton>
          )}
        </s-section>
      )}
      {definition && (
        <s-section heading="Entries">
          {pageLoading && (
            <LoadingState label="Loading entries…" />
          )}
          {!pageLoading && !pageReady && (
            <div className="vsn-notice error" role="alert">
              {pageError || "Could not verify this page of entries."}
              <ActionButton disabled={busy} onClick={() => requestPage(definition.type, "retry")}>Retry page</ActionButton>
            </div>
          )}
          {pageReady && !selectedEntries.length && (
              <div className="vsn-empty">
                <h3>No entries on this page</h3>
                <p>
                  Add your first entry above or reload from the first page. New
                  content starts as a draft.
                </p>
              </div>
            )}
          <div
            className="vsn-table-wrap"
            role="region"
            aria-label="Metaobject entries"
            // Scrollable tables must remain keyboard reachable, as in Plans.
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            aria-busy={pageLoading}
          >
          <s-table>
            <s-table-header-row>
              <s-table-header listSlot="primary">Entry</s-table-header>
              <s-table-header>Status</s-table-header>
              <s-table-header>Actions</s-table-header>
            </s-table-header-row>
            <s-table-body>
              {selectedEntries.map((entry) => (
                <s-table-row key={entry.id}>
                  <s-table-cell>
                    <div>{metaobjectEntryLabel(definition, entry)}</div>
                    <div className="vsn-field-details">{entry.handle}</div>
                  </s-table-cell>
                  <s-table-cell>
                    {entry.capabilities?.publishable?.status ||
                      "Not publishable"}
                  </s-table-cell>
                  <s-table-cell>
                    <ActionButton
                      disabled={
                        entryLocked || !pageReady
                      }
                      onClick={() => {
                        if (entryLocked || submissionGate.current.active) return;
                        setSubmissionError("");
                        mutation.reset();
                        freshEntry.reset();
                        setRefreshTarget(null);
                        setEditing(entry);
                        if (typeof requestAnimationFrame === "function")
                          requestAnimationFrame(() =>
                            document
                              .getElementById("entry-editor")
                              ?.scrollIntoView({
                                behavior: "smooth",
                                block: "start",
                              }),
                          );
                        setHandle(entry.handle);
                        setValues(
                          Object.fromEntries(
                            entry.fields.map((f) => [f.key, f.value || ""]),
                          ),
                        );
                        setStatus(
                          entry.capabilities?.publishable?.status || "DRAFT",
                        );
                        setPublicConfirm(false);
                      }}
                    >
                      Edit
                    </ActionButton>
                    <ActionButton
                      tone="critical"
                      disabled={
                        entryLocked || !pageReady
                      }
                      onClick={() => {
                        if (entryLocked || submissionGate.current.active) return;
                        if (
                          window.confirm(
                            `Remove ${entry.handle}? References may become empty.`,
                          )
                        ) {
                          submit({
                            action: "deleteEntry",
                            definitionId,
                            type: definition.type,
                            id: entry.id,
                            updatedAt: entry.updatedAt,
                            confirm: `DELETE_ENTRY:${entry.id}:${entry.handle}`,
                          }, entry);
                        }
                      }}
                    >
                      Remove
                    </ActionButton>
                  </s-table-cell>
                </s-table-row>
              ))}
            </s-table-body>
          </s-table>
          </div>
          <div className="vsn-action-row">
            <ActionButton disabled={busy || pageLoading || !selectedPage || selectedPage.index === 0}
              onClick={() => requestPage(definition.type, "previous")}>
              Previous entries
            </ActionButton>
            <span role="status" className="vsn-field-details">
              Page {(selectedPage?.index ?? 0) + 1}{pageReady ? ` · ${selectedEntries.length} entries` : ""}
            </span>
            <ActionButton disabled={busy || !nextPageAvailable}
              onClick={() => requestPage(definition.type, "next", entries.data)}>
              Next entries
            </ActionButton>
            <ActionButton disabled={busy || pageLoading}
              onClick={() => requestPage(definition.type)}>
              Reload from first page
            </ActionButton>
          </div>
          {mutationAction === "deleteEntry" && mutationNotice}
        </s-section>
      )}
      {[references, freshEntry].map((f, i) =>
        f.data?.error ? (
          <s-banner key={i} tone="critical">
            {f.data.error}
          </s-banner>
        ) : null,
      )}
      {!definition && ["saveEntry", "deleteEntry"].includes(mutationAction) && mutationNotice}
      <Link to={{ pathname: "/app/guide", search: location.search }}>
        Setup and recovery guidance
      </Link>
    </s-page>
  );
}
