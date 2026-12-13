import ActionButton from "../components/ActionButton";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useFetcher, useLocation } from "react-router";
import { CSV_MAX_BYTES, csvByteLimit, exportValueCsv, importApplyInput, importApiUrl, importChunkKey, canAutoSubmitImportChunk, reconcileImportResult, latestImportSnapshot, createImportSubmissionGate, importFailureForJob } from "../bulk-csv";
import { createCsvFileSelection } from "../csv-file-selection";
import { tryDownloadCsv } from "../download-csv";
import { PageIntro, HelpLink } from "../components/Workspace";
import { LoadingState } from "../components/LoadingState";
import ImportReview from "../components/ImportReview";

export default function Import() {
  const list = useFetcher(),
    detail = useFetcher(),
    mutation = useFetcher(),
    location = useLocation();
  const fileSelection = useRef(null);
  const lastChunk = useRef(null);
  const handledMutation = useRef(null);
  const gate = useRef(null);
  if (!gate.current) gate.current = createImportSubmissionGate();
  const [submitting, setSubmitting] = useState(false);
  const [failure, setFailure] = useState(null);
  const [mutationSnapshot, setMutationSnapshot] = useState(null);
  const [recoveryRequired, setRecoveryRequired] = useState(false);
  if (!fileSelection.current)
    fileSelection.current = createCsvFileSelection(CSV_MAX_BYTES);
  const [csv, setCsv] = useState(""),
    [selected, setSelected] = useState(new URLSearchParams(location.search).get("id") || ""),
    [confirmed, setConfirmed] = useState(null),
    [fileError, setFileError] = useState(""),
    [visibleExport, setVisibleExport] = useState(null),
    [showTemplate, setShowTemplate] = useState(false),
    [downloadError, setDownloadError] = useState(null),
    [autoApply, setAutoApply] = useState(null);
  const templateCsv = exportValueCsv([
    {
      ownerType: "PRODUCT",
      ownerId: "gid://shopify/Product/REPLACE",
      namespace: "vsn_metafields",
      key: "care",
      type: "single_line_text_field",
      value: "Example text",
    },
  ]);
  const url = useCallback(
    (params = {}) => importApiUrl(location.search, params),
    [location.search],
  );
  const load = list.load,
    loadDetail = detail.load;
  useEffect(() => {
    load(url());
  }, [load, url]);
  useEffect(() => {
    if (selected) loadDetail(url({ id: selected }));
    lastChunk.current = null;
    setConfirmed(null);
    setAutoApply(null);
    setVisibleExport(null);
    setDownloadError((current) => current === "template" ? current : null);
  }, [selected, loadDetail, url]);
  useEffect(() => {
    if (mutation.state !== "idle" || handledMutation.current === mutation.data) return;
    handledMutation.current = mutation.data;
    const ticket = gate.current.pending;
    if (!ticket) return;
    gate.current.release(ticket);
    setSubmitting(false);
    if (mutation.data?.ok) {
      if (mutation.data.removedId) {
        if (ticket.action !== "remove" || mutation.data.removedId !== ticket.id) {
          setFailure({ id: ticket.id, action: ticket.action, message: "Could not confirm the removed job. Refresh before continuing." });
          setRecoveryRequired(Boolean(ticket.id));
          load(url());
          return;
        }
        setMutationSnapshot(null);
        setSelected((current) => current === mutation.data.removedId ? "" : current);
        load(url());
      } else if (mutation.data.job) {
        const updated = (!ticket.id || ticket.id === mutation.data.job.id)
          ? reconcileImportResult(ticket.snapshot, mutation.data.job, ticket.action)
          : null;
        if (!updated) {
          // Do not replay a mutation just because its response cannot be merged.
          setAutoApply(null);
          setMutationSnapshot(null);
          setFailure({ id: ticket.id, action: ticket.action, message: "Could not confirm the import response. Refresh before continuing." });
          setRecoveryRequired(Boolean(ticket.id));
          if (ticket.id) loadDetail(url({ id: ticket.id }));
          load(url());
        } else {
          setMutationSnapshot(updated);
          setSelected(updated.id);
          setRecoveryRequired(false);
          // The response is authoritative for the processed revision. Avoid
          // explicit full-detail and list reloads for every intermediate chunk.
          if (!["validating", "paused"].includes(updated.status) ||
              !ticket.snapshot) load(url());
        }
      }
      setConfirmed(null);
    } else {
      setAutoApply(null);
      setConfirmed(null);
      setFailure({ id: ticket.id, action: ticket.action,
        message: mutation.data?.error || "Import response could not be confirmed." });
      setRecoveryRequired(Boolean(ticket.id));
      if (!ticket.id) load(url());
    }
  }, [mutation.state, mutation.data, load, url, loadDetail]);
  const job = latestImportSnapshot(selected, detail.data, mutationSnapshot),
    busy = submitting || mutation.state !== "idle";
  const jobCurrent = Boolean(job && detail.state === "idle" &&
    !recoveryRequired && handledMutation.current === mutation.data);
  const currentFailure = importFailureForJob(failure, job);
  const leaseActive = job?.lease?.active === true;
  const actionBlocked = busy || !jobCurrent || leaseActive;
  const confirmedInput = importApplyInput(job, confirmed);
  const autoInput = importApplyInput(job, autoApply);
  const maxBytes = csvByteLimit(list.data?.plan?.limits?.importRows ?? 100);
  const csvBytes = useMemo(() => new TextEncoder().encode(csv).byteLength, [csv]);
  const oversized = csvBytes > maxBytes;
  const limitMessage = `Your plan accepts CSV files up to ${maxBytes >= 1000000 ? `${maxBytes / 1000000} MB` : `${maxBytes / 1000} KB`}. Use a smaller file or split the import.`;
  // Large jobs validate and apply in bounded server chunks; keep requesting
  // the next chunk until the job settles or a request fails.
  const idle =
    !busy && detail.state === "idle" && !currentFailure;
  const nextChunk =
    job && jobCurrent && idle && !leaseActive
      ? job.status === "validating"
        ? "validate"
        : autoInput && job.status === "paused"
          ? "apply"
          : null
      : null;
  useEffect(() => {
    if (!nextChunk || !canAutoSubmitImportChunk(nextChunk, job, lastChunk.current, mutationSnapshot)) return;
    const input = nextChunk === "validate"
      ? { action: "validate", id: job.id, revision: job.revision }
      : importApplyInput(job, autoApply);
    if (!input) return;
    submit(input);
    // The ref blocks repeated dispatch of the same reviewed revision.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nextChunk, job?.id, job?.revision]);
  useEffect(() => {
    if (!autoInput || currentFailure)
      setAutoApply(null);
  }, [autoInput, currentFailure]);
  const beforeCsv = useMemo(() => job ? exportValueCsv(
    job.rows
      .filter((row) => row.valid && row.before !== null)
      .map((row) => ({ ...row, value: row.before })),
  ) : "", [job]);
  const proposedCsv = useMemo(() => job ? exportValueCsv(job.rows.filter((row) => row.valid)) : "", [job]);
  const requestDownload = (kind, filename, source) => {
    const dispatched = tryDownloadCsv(filename, source);
    setDownloadError(dispatched ? null : kind);
    if (!dispatched) {
      if (kind === "template") setShowTemplate(true);
      else setVisibleExport(kind);
    }
  };
  function submit(input) {
    if (busy || (input.action !== "preview" && (actionBlocked || input.id !== job?.id))) return false;
    const ticket = gate.current.reserve(input, input.id === job?.id ? job : null);
    if (!ticket) return false;
    const key = importChunkKey(input.action, input);
    if (key) lastChunk.current = key;
    setSubmitting(true);
    setFailure(null);
    const fail = () => {
      if (!gate.current.release(ticket)) return;
      setSubmitting(false);
      setAutoApply(null);
      setConfirmed(null);
      setFailure({ id: ticket.id, action: ticket.action,
        message: "Import request could not be confirmed. Refresh before continuing." });
      setRecoveryRequired(Boolean(ticket.id));
      if (!ticket.id) load(url());
    };
    try {
      Promise.resolve(mutation.submit(input.action === "apply" ? { ...input, transfer: "result-patch-v1" } : input, {
        method: "post",
        encType: "application/json",
        action: url(),
      })).catch(fail);
      return true;
    } catch {
      fail();
      return false;
    }
  }
  return (
    <s-page inline-size="large" heading="Previewed metafield imports">
      <PageIntro
        eyebrow="Bulk updates"
        title="See every change before you apply it."
        description="Import structured values, review before-and-after snapshots and resume saved jobs without losing your place."
      >
        <HelpLink topic="imports">CSV guide & recovery</HelpLink>
      </PageIntro>
      {!list.data && (
        <LoadingState label="Loading saved import jobs…" skeleton />
      )}
      <s-text>
        Your plan allows {list.data?.plan?.limits?.importRows ?? "checking"}{" "}
        rows per import job.{" "}
        <HelpLink topic="plans">Compare plan limits</HelpLink>
      </s-text>
      <s-section heading="CSV input">
        <s-text>
          Import product, variant or collection values in one CSV file. Large
          files are validated and applied in chunks automatically. This
          workflow writes selected custom fields after preview and leaves
          definition metadata unchanged. Each value is a JSON-encoded string in
          value_json.
        </s-text>
        <ActionButton
          onClick={() => requestDownload("template", "metafields-template.csv", templateCsv)}
        >
          Download CSV template
        </ActionButton>
        <ActionButton
          aria-expanded={showTemplate}
          aria-controls={showTemplate ? "visible-import-template" : undefined}
          onClick={() => {
            setShowTemplate(!showTemplate);
            if (downloadError === "template") setDownloadError(null);
          }}
        >
          {showTemplate ? "Hide CSV template" : "Show CSV template"}
        </ActionButton>
        {downloadError === "template" && (
          <div className="vsn-notice error" role="alert">
            The browser could not start the download. Copy the CSV template below instead.
          </div>
        )}
        {showTemplate && (
          <div>
            <label htmlFor="visible-import-template">CSV template for copying</label>
            <p>If your browser blocks the download, copy this template and replace the sample values.</p>
            <textarea id="visible-import-template" readOnly value={templateCsv}
              rows={4} style={{ width: "100%" }} />
          </div>
        )}
        <label>
          CSV file{" "}
          <input
            type="file"
            accept=".csv,text/csv"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              e.target.value = "";
              setCsv("");
              setFileError("");
              const result = await fileSelection.current.read(file, maxBytes);
              if (result.status === "ready") setCsv(result.csv);
              if (result.status === "oversized") setFileError("oversized");
              if (result.status === "unreadable") setFileError("unreadable");
            }}
          />
        </label>
        <s-text-area
          label="CSV content"
          value={csv}
          onInput={(e) => {
            fileSelection.current.invalidate();
            setFileError("");
            setCsv(e.target.value);
          }}
        />
        {(oversized || fileError) && (
          <div className="vsn-notice error" role="alert">
            {oversized || fileError === "oversized" ? limitMessage : "The CSV file could not be read. Choose it again."}
          </div>
        )}
        <ActionButton
          variant="primary"
          loading={busy}
          disabled={!csv || oversized || busy || Boolean(autoApply)}
          onClick={() => {
            if (!csv || oversized || busy || autoApply) return;
            submit({ action: "preview", csv });
          }}
        >
          Validate and preview
        </ActionButton>
      </s-section>
      <s-section heading="Saved jobs">
        {list.state === "idle" && list.data?.ok && !list.data.jobs?.length && (
          <div className="vsn-empty">
            <h3>No saved imports yet</h3>
            <p>
              Download the CSV template, add your values and preview the changes
              above.
            </p>
          </div>
        )}
        <s-select
          key={(list.data?.jobs || []).map((item) => `${item.id}:${item.revision}`).join("|")}
          label="Import job"
          value={selected}
          disabled={busy || Boolean(autoApply)}
          onInput={(e) => {
            if (busy || autoApply || gate.current.pending) return;
            setConfirmed(null);
            setFailure(null);
            setMutationSnapshot(null);
            setRecoveryRequired(false);
            setSelected(e.target.value);
          }}
        >
          <s-option value="">Choose a job</s-option>
          {(list.data?.jobs || []).map((j) => (
            <s-option key={j.id} value={j.id}>
              {j.createdAt} · {j.status} · {j.cursor} processed
            </s-option>
          ))}
        </s-select>
        <ActionButton
          loading={detail.state !== "idle"}
          disabled={!selected || busy || Boolean(autoApply) || detail.state !== "idle"}
          onClick={() => {
            if (busy || autoApply || gate.current.pending || detail.state !== "idle") return;
            setConfirmed(null);
            setMutationSnapshot(null);
            setRecoveryRequired(false);
            lastChunk.current = null;
            loadDetail(url({ id: selected }));
          }}
        >
          Refresh selected job
        </ActionButton>
        {job && (
          <>
            <s-text>
              Status: {job.status} · Processed: {job.cursor}/{job.rows.length} ·
              Revision: {job.revision}
            </s-text>
            {(job.status === "validating" || autoApply) && (
              <LoadingState
                label={
                  job.status === "validating"
                    ? `Validating rows ${job.cursor} of ${job.rows.length}…`
                    : `Applying rows ${job.cursor} of ${job.rows.length}…`
                }
              />
            )}
            {job.status === "validating" && currentFailure && (
              <ActionButton
                disabled={actionBlocked}
                onClick={() => {
                  if (actionBlocked) return;
                  submit({ action: "validate", id: job.id, revision: job.revision });
                }}
              >
                Resume validation
              </ActionButton>
            )}
            <ImportReview key={job.id} job={job} updating={busy || !jobCurrent} />
            {recoveryRequired ? (
              <div className="vsn-notice warning" role="alert">
                Refresh the selected job before continuing. An interrupted request may have already changed Shopify values.
              </div>
            ) : !jobCurrent && <LoadingState label="Refreshing reviewed job…" />}
            {leaseActive && (
              <div className="vsn-notice warning" role="status">
                Another request held the processing lease for this job at the last refresh.
                Refresh the selected job after the chunk finishes or the lease expires.
                {job.lease.expiresAt && <s-text>Lease expires: {job.lease.expiresAt}</s-text>}
              </div>
            )}
            {job.status === "running" && !leaseActive && jobCurrent && (
              <div className="vsn-notice warning" role="status">
                This job has no active processing lease. Review its saved snapshot and confirm again to resume safely.
              </div>
            )}
            {autoApply && (
              <ActionButton onClick={() => { setAutoApply(null); setConfirmed(null); }}>
                Stop after current chunk
              </ActionButton>
            )}
            <s-text>
              Invalid rows are skipped. Changed values are conflicts and need a
              new preview. Before export includes previously existing values; it
              omits new values that must be removed individually if you need to
              undo them.
            </s-text>
            <ActionButton
              onClick={() =>
                requestDownload("before", `metafields-before-${job.id}.csv`, beforeCsv)
              }
            >
              Export before snapshot
            </ActionButton>
            <ActionButton
              onClick={() =>
                requestDownload("proposed", `metafields-proposed-${job.id}.csv`, proposedCsv)
              }
            >
              Export proposed values
            </ActionButton>
            <ActionButton
              aria-expanded={visibleExport === "before"}
              aria-controls={visibleExport === "before" ? "visible-import-export" : undefined}
              onClick={() => {
                setVisibleExport(visibleExport === "before" ? null : "before");
                setDownloadError(null);
              }}
            >
              Show before CSV
            </ActionButton>
            <ActionButton
              aria-expanded={visibleExport === "proposed"}
              aria-controls={visibleExport === "proposed" ? "visible-import-export" : undefined}
              onClick={() => {
                setVisibleExport(visibleExport === "proposed" ? null : "proposed");
                setDownloadError(null);
              }}
            >
              Show proposed CSV
            </ActionButton>
            {(downloadError === "before" || downloadError === "proposed") && (
              <div className="vsn-notice error" role="alert">
                The browser could not start the download. Copy the CSV snapshot below instead.
              </div>
            )}
            {visibleExport && (
              <div>
                <label htmlFor="visible-import-export">{visibleExport === "before" ? "Before snapshot CSV" : "Proposed values CSV"}</label>
                <p>If your browser blocks the download, select and copy this CSV.</p>
                <textarea id="visible-import-export" readOnly value={visibleExport === "before" ? beforeCsv : proposedCsv}
                  rows={8} style={{ width: "100%" }} />
              </div>
            )}
            {["preview", "paused", "running"].includes(job.status) && (
              <>
                <s-switch
                  label={`Apply only valid rows from preview ${job.inputHash.slice(0, 12)}`}
                  checked={Boolean(confirmedInput)}
                  disabled={actionBlocked || Boolean(autoApply)}
                  onChange={(event) => setConfirmed(event.currentTarget.checked
                    ? { id: job.id, inputHash: job.inputHash } : null)}
                />
                <ActionButton
                  variant="primary"
                  loading={busy}
                  disabled={
                    actionBlocked ||
                    autoApply ||
                    !confirmedInput ||
                    !job.rows.some((r) => r.valid)
                  }
                  onClick={() => {
                    if (actionBlocked || autoApply || !confirmedInput) return;
                    if (submit(confirmedInput)) setAutoApply(confirmed);
                  }}
                >
                  {job.status === "preview" ? "Apply all valid rows" : "Resume confirmed import"}
                </ActionButton>
              </>
            )}
            {job.status === "complete" &&
              job.results.some((r) => r.status === "failed") && (
                <ActionButton
                  loading={busy}
                  disabled={actionBlocked || Boolean(autoApply) || !list.data?.plan?.features?.retryImports}
                  onClick={() => {
                    if (actionBlocked || autoApply) return;
                    if (
                      window.confirm(
                        "Retry failed rows against the original snapshot? Changed values stay conflicts.",
                      )
                    )
                      submit({
                        action: "retry",
                        id: job.id,
                        revision: job.revision,
                        confirm: `RETRY:${job.id}:${job.inputHash}`,
                      });
                  }}
                >
                  Prepare failed rows for retry
                </ActionButton>
              )}
            {job.status === "complete" &&
              job.results.some((r) => r.status === "failed") &&
              !list.data?.plan?.features?.retryImports && (
                <div className="vsn-notice warning">
                  Failed-row retry is included in Premium. Your snapshots remain
                  available; you can also prepare a fresh CSV preview.{" "}
                  <HelpLink topic="plans">Compare Premium</HelpLink>
                </div>
              )}
            <ActionButton
              tone="critical"
              disabled={actionBlocked || Boolean(autoApply)}
              onClick={() => {
                if (actionBlocked || autoApply) return;
                if (
                  window.confirm(
                    "Remove this saved job and snapshots? Shopify values stay unchanged.",
                  )
                ) {
                  submit({
                    action: "remove",
                    id: job.id,
                    revision: job.revision,
                    confirm: `REMOVE_JOB:${job.id}`,
                  });
                }
              }}
            >
              Remove saved job
            </ActionButton>
          </>
        )}
      </s-section>
      {selected && detail.state !== "idle" && (
        <LoadingState label="Loading your saved preview…" skeleton={!job} />
      )}
      {busy && <LoadingState label="Processing the confirmed import action…" />}
      {failure && (!failure.id || failure.id === selected) && <s-banner tone="critical">{failure.message}</s-banner>}
      {[list, detail].map((f, i) =>
        f.data?.error ? (
          <s-banner tone="critical" key={i}>
            {f.data.error}
          </s-banner>
        ) : null,
      )}
      <Link to={{ pathname: "/app/guide", search: location.search }}>
        Recovery guidance and diagnostics
      </Link>
    </s-page>
  );
}
