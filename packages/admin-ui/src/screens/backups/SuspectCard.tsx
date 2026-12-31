// One suspect: why it is one, the old file's version beside the document as
// it is here now (field by field, the rows that differ marked, as a conflict
// shows its versions), and Accept, Accept with my edits, and Discard.
// Accepting sends the suspect's current as ifVersion, so a document changed
// meanwhile refuses it rather than being overwritten.

import { useState } from "react";
import { api, ApiError } from "../../api/client.ts";
import { useNames } from "../../api/names.ts";
import type { Schemas } from "../../api/schema.ts";
import { errorMessage, formatDateTime } from "../../app/format.ts";
import { useMe } from "../../app/session.ts";
import { ConfirmDialog } from "../../components/ConfirmDialog.tsx";
import { Name } from "../../components/Name.tsx";
import { useReadOnly } from "../database/read-only.tsx";
import { conflictRows, sameNames } from "../documents/conflict.ts";
import { blankRow, contentToRows, rowsToContent, type FieldRow } from "../documents/fields.ts";
import { FieldRows } from "../documents/FieldRows.tsx";

type Suspect = Schemas["Suspect"];
type Version = Schemas["ConflictVersion"];

export const REASONS: Readonly<Record<Suspect["reason"], { badge: string; text: string }>> = {
  absent: {
    badge: "Not here",
    text: "This replica doesn't have the document. Accepting brings it back, which may bring back a document someone deleted.",
  },
  concurrent: {
    badge: "Changed in both",
    text: "The old file changed the document in a way this replica never saw. Accepting makes the old file's version the document.",
  },
  deleted: {
    badge: "Deleted there",
    text: "The old file deleted the document, which is still here. Accepting deletes it.",
  },
};

/** The words for one a sync brought, or an old file: two versions that look the same to a sync. */
export function sameClockWords(suspect: Pick<Suspect, "fromName">): { there: string; text: string } {
  const other = suspect.fromName ?? "Another replica";
  return {
    there: suspect.fromName === undefined ? "In the other replica" : `On ${suspect.fromName}`,
    text: `${other} has another version of this document that looks the same to a sync, so each keeps its own until someone chooses. Choose here, and it is settled on every server.`,
  };
}

type Asking = "accept" | "discard" | undefined;

/** Whether an error means the suspect was decided meanwhile, or the document changed. */
function isStale(error: unknown): boolean {
  return error instanceof ApiError && (error.code === "STALE_VERSION" || error.code === "NOT_FOUND");
}

export function SuspectCard({ databaseId, suspect, onDecided, onStale }: { databaseId: string; suspect: Suspect; onDecided: () => void; onStale: () => void }) {
  const me = useMe();
  const readOnly = useReadOnly();
  const [asking, setAsking] = useState<Asking>(undefined);
  const [draft, setDraft] = useState<readonly FieldRow[] | undefined>(undefined);
  const [problems, setProblems] = useState<ReadonlyMap<string, string>>(new Map());
  const [focusKey, setFocusKey] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | undefined>(undefined);
  const deletion = suspect.document.deleted;
  const both = [suspect.document, ...(suspect.currentDocument === undefined ? [] : [suspect.currentDocument])];
  // Who may read or write it, shown only when that differs: it can be all that does.
  const access = (["readers", "writers"] as const).filter((list) => !deletion && both.some((document) => !sameNames(document[list], suspect.document[list])));
  const book = useNames(both.flatMap((document) => [document.updatedBy, ...access.flatMap((list) => document[list])]));
  const names = (ids: readonly string[]) => ids.map((id) => (id === "*" ? "Everyone with access" : book.label(id, me.personId).text)).join(", ");

  const versions: Version[] = [
    ...(suspect.currentDocument === undefined ? [] : [{ document: suspect.currentDocument, isPrimary: true, authorized: true, deleted: false }]),
    { document: suspect.document, isPrimary: suspect.currentDocument === undefined, authorized: true, deleted: deletion },
  ];
  const clash = suspect.sameClock ? sameClockWords(suspect) : undefined;
  const there = clash?.there ?? "In the old file";
  const labels = [...(suspect.currentDocument === undefined ? [] : ["Here now"]), there];
  const rows = conflictRows(versions);
  const ifVersion = suspect.current === null ? {} : { ifVersion: suspect.current };

  const decide = async (what: "accept" | "content" | "discard") => {
    setBusy(true);
    setMessage(undefined);
    try {
      const params = { databaseId, key: suspect.key };
      if (what === "discard") {
        await api("discardSuspect", { params });
      } else if (what === "accept") {
        await api("acceptSuspect", { params, body: ifVersion });
      } else {
        const built = rowsToContent(draft ?? []);
        if (!built.ok) {
          setProblems(built.problems);
          setMessage(built.problems.size === 1 ? "One field needs fixing first." : `${built.problems.size} fields need fixing first.`);
          setBusy(false);
          return;
        }
        await api("acceptSuspectWithContent", { params, body: { ...ifVersion, content: built.content, fieldTypes: built.fieldTypes } });
      }
      onDecided();
    } catch (error) {
      setBusy(false);
      setAsking(undefined);
      if (isStale(error)) {
        setMessage("The document changed, or someone decided this suspect, since it was listed. The list is read again.");
        onStale();
      } else {
        setMessage(errorMessage(error));
      }
    }
  };

  const startEdits = () => {
    setDraft(contentToRows(suspect.document.content, suspect.document.fieldTypes));
    setProblems(new Map());
  };

  const reason = REASONS[suspect.reason];
  return (
    <article className="card suspect" aria-label={`Suspect: document ${suspect.documentId}`}>
      <header className="suspect-head">
        <span className={clash !== undefined || suspect.reason === "concurrent" ? "badge amber" : "badge red"}>{clash === undefined ? reason.badge : "Two versions"}</span>
        <span className="mono small" title={suspect.documentId}>
          {suspect.documentId}
        </span>
        <span className="muted small">{clash === undefined ? "Recovered" : "Found"} {formatDateTime(suspect.recoveredAt)}</span>
      </header>
      <p className="small">{clash?.text ?? reason.text}</p>
      <div className="table-box conflict-table" tabIndex={0} role="region" aria-label={`Document ${suspect.documentId}: here and in the ${clash === undefined ? "old file" : "other replica"}, scrollable`}>
        <table>
          <caption className="visually-hidden">The document here now and in the {clash === undefined ? "old file" : "other replica"}</caption>
          <thead>
            <tr>
              <th scope="col">Field</th>
              {labels.map((label) => (
                <th scope="col" key={label}>
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr className="envelope-row">
              <th scope="row">Updated</th>
              {versions.map((version, index) => (
                <td key={labels[index]}>
                  {formatDateTime(version.document.updatedAt)}, <Name label={book.label(version.document.updatedBy, me.personId)} />
                </td>
              ))}
            </tr>
            {deletion ? (
              <tr className="differs">
                <th scope="row">
                  Deleted <span className="badge amber">differs</span>
                </th>
                {versions.map((version, index) => (
                  <td key={labels[index]}>{version.deleted ? `The ${clash === undefined ? "old file" : "other replica"} deleted the document` : "no"}</td>
                ))}
              </tr>
            ) : null}
            {access.map((list) => (
              <tr key={list} className="envelope-row differs">
                <th scope="row">
                  {list === "readers" ? "Readers" : "Writers"} <span className="badge amber">differs</span>
                </th>
                {versions.map((version, index) => (
                  <td key={labels[index]}>{names(version.document[list])}</td>
                ))}
              </tr>
            ))}
            {rows.map((row) => (
              <tr key={row.field} className={row.differs ? "differs" : undefined}>
                <th scope="row">
                  <span className="mono-ish">{row.field === "" ? "(no name)" : row.field}</span> {row.differs ? <span className="badge amber">differs</span> : null}
                </th>
                {row.cells.map((value, index) => (
                  <td key={labels[index]} className={[value.muted === true ? "muted" : "", value.json === true ? "mono" : ""].filter((c) => c !== "").join(" ") || undefined}>
                    {value.text}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {draft === undefined ? (
        <div className="actions">
          <button type="button" className="button primary" disabled={busy || readOnly !== undefined} title={readOnly} onClick={() => setAsking("accept")}>
            {deletion ? "Accept: delete the document" : clash === undefined ? "Accept" : "Use the other version"}
          </button>
          {deletion ? null : (
            <button type="button" className="button" disabled={busy || readOnly !== undefined} title={readOnly} onClick={startEdits}>
              {clash === undefined ? "Accept with my edits…" : "Use it with my edits…"}
            </button>
          )}
          <button type="button" className="button" disabled={busy} onClick={() => setAsking("discard")}>
            {clash === undefined ? "Discard" : "Keep the one here"}
          </button>
        </div>
      ) : (
        <div className="conflict-editor">
          <h3 className="section-label">The {clash === undefined ? "old file" : "other replica"}&apos;s version, with your edits</h3>
          <FieldRows rows={draft} problems={problems} readOnly={false} focusKey={focusKey} onChange={setDraft} />
          <div className="actions">
            <button
              type="button"
              className="button"
              onClick={() => {
                const row = blankRow();
                setDraft([...draft, row]);
                setFocusKey(row.key);
              }}
            >
              Add field
            </button>
            <button type="button" className="button primary" disabled={busy} onClick={() => void decide("content")}>
              {busy ? "Accepting…" : "Accept with these edits"}
            </button>
            <button type="button" className="button" disabled={busy} onClick={() => setDraft(undefined)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <div aria-live="polite">
        {message === undefined ? null : (
          <p role="alert" className="error">
            {message}
          </p>
        )}
      </div>

      {asking === "accept" ? (
        <ConfirmDialog
          title={deletion ? "Delete the document?" : `Accept the ${clash === undefined ? "old file" : "other replica"}'s version?`}
          confirmLabel={busy ? "Accepting…" : deletion ? "Delete it" : "Accept"}
          danger={deletion || suspect.reason === "absent"}
          busy={busy}
          onConfirm={() => void decide("accept")}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            {deletion
              ? `The document is deleted, as the ${clash === undefined ? "old file" : "other replica"} had it, on every replica when they sync.`
              : suspect.reason === "absent"
                ? "The document comes back as the old file had it, on every replica when they sync. If someone deleted it on purpose, it comes back anyway."
                : "It becomes the document, replacing what is here now, on every replica when they sync."}
          </p>
        </ConfirmDialog>
      ) : asking === "discard" ? (
        <ConfirmDialog
          title={clash === undefined ? "Discard this suspect?" : "Keep the version here?"}
          confirmLabel={clash === undefined ? (busy ? "Discarding…" : "Discard") : busy ? "Keeping it…" : "Keep the one here"}
          busy={busy}
          onConfirm={() => void decide("discard")}
          onCancel={() => setAsking(undefined)}
        >
          <p>
            {clash === undefined
              ? "Nothing is written: the document stays as it is here. Recovering from the same file again won't offer this version."
              : "The document stays as it is here, and becomes so on every server when they sync. The other version is dropped."}
          </p>
        </ConfirmDialog>
      ) : null}
    </article>
  );
}
