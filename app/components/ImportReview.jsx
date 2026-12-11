import { useMemo, useState } from "react";
import PropTypes from "prop-types";
import ActionButton from "./ActionButton";
import { IMPORT_REVIEW_FILTERS, importReview, importJobProgress } from "../bulk-csv";

const labels = {
  all: "All rows", validating: "Validating", valid: "Valid / pending apply",
  invalid: "Invalid", saved: "Saved", unchanged: "Unchanged", conflict: "Conflict",
  failed: "Failed", unknown: "Unknown",
};
export default function ImportReview({ job, updating = false }) {
  const [filter, setFilter] = useState("all"), [search, setSearch] = useState(""),
    [page, setPage] = useState(1), [pageSize, setPageSize] = useState(50);
  const review = useMemo(() => importReview(job, filter, search, page, pageSize),
    [job, filter, search, page, pageSize]);
  const progress = importJobProgress(job);
  return (
    <div aria-busy={updating}>
      {updating && <p role="status">Showing the last loaded snapshot while processing or refreshing.</p>}
      <div role="status">
        <s-text>{progress.phase === "validation" ? "Validated" : progress.phase === "review" ? "Preview ready" : "Processed"}: {progress.done}/{progress.total} rows ({progress.percent}%)</s-text>
        <progress aria-label={progress.phase + " progress"} max={Math.max(1, progress.total)} value={progress.done} style={{ width: "100%" }} />
      </div>
      <div className="vsn-action-row">
        {IMPORT_REVIEW_FILTERS.filter(status => status !== "all" && review.counts[status] > 0).map(status =>
          <ActionButton key={status} aria-pressed={filter === status} onClick={() => { setFilter(status); setPage(1); }}>
            {labels[status]}: {review.counts[status]}
          </ActionButton>)}
      </div>
      <s-select label="Review rows by result" value={filter} onInput={event => { setFilter(event.target.value); setPage(1); }}>
        {IMPORT_REVIEW_FILTERS.map(status => <s-option key={status} value={status}>{labels[status]} ({review.counts[status]})</s-option>)}
      </s-select>
      <s-search-field label="Search CSV line, resource or field" value={search} onInput={event => { setSearch(event.target.value); setPage(1); }} />
      <s-select label="Rows per page" value={String(pageSize)} onInput={event => { setPageSize(Number(event.target.value)); setPage(1); }}>
        {[25, 50, 100, 200].map(size => <s-option key={size} value={String(size)}>{size}</s-option>)}
      </s-select>
      <div className="vsn-table-wrap" role="region" aria-label="Import preview rows"
        // Scrollable tables must be keyboard reachable.
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}>
        <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Row / resource</s-table-header>
            <s-table-header>Field</s-table-header>
            <s-table-header>Before → proposed</s-table-header>
            <s-table-header>Result</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {review.rows.map(({ index, row, result, status }) => (
              <s-table-row key={index}>
                <s-table-cell>{row.row} / {row.ownerId || "—"}</s-table-cell>
                <s-table-cell>{row.namespace && row.key ? row.namespace + "." + row.key + " (" + row.type + ")" : "—"}</s-table-cell>
                <s-table-cell><s-text>{row.before === null ? "[absent]" : row.before ?? "—"} → {row.value ?? "—"}</s-text></s-table-cell>
                <s-table-cell>{labels[status]} {result?.error || row.error}</s-table-cell>
              </s-table-row>
            ))}
          </s-table-body>
        </s-table>
      </div>
      {!review.matchingCount && <p role="status">No matching rows. Change the filter or search.</p>}
      <div className="vsn-action-row">
        <ActionButton disabled={review.page === 1} onClick={() => setPage(review.page - 1)}>Previous rows</ActionButton>
        <span role="status">Page {review.page} of {review.pageCount} · {review.matchingCount} matching rows</span>
        <ActionButton disabled={review.page >= review.pageCount} onClick={() => setPage(review.page + 1)}>Next rows</ActionButton>
        <ActionButton onClick={() => { setFilter("all"); setSearch(""); setPage(1); }}>Reset review filters</ActionButton>
      </div>
    </div>
  );
}
ImportReview.propTypes = { job: PropTypes.object.isRequired, updating: PropTypes.bool };
