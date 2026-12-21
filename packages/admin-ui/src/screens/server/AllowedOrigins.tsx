// The Settings card for web apps on other addresses (allowedOrigins): one
// address per row, Add and Remove, the server's warnings under each saved
// address, a refusal at the row it is about, and what listing an app means.
// In effect as soon as the settings are saved: no restart.

import { useEffect, useId, useRef, useState } from "react";
import { MAX_ALLOWED_ORIGINS, type SettingsView } from "./server-settings.ts";

export interface OriginProblem {
  /** The row it is about; undefined for the list as a whole. */
  readonly row: number | undefined;
  readonly text: string;
}

export function AllowedOrigins({
  rows,
  onChange,
  warnings,
  problem,
  publicUrl,
}: {
  readonly rows: readonly string[];
  readonly onChange: (rows: readonly string[]) => void;
  readonly warnings: SettingsView["allowedOriginWarnings"];
  readonly problem: OriginProblem | undefined;
  /** The server's own public address, as saved. */
  readonly publicUrl: string;
}) {
  const id = useId();
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const addButton = useRef<HTMLButtonElement | null>(null);
  // Where focus goes after Add or Remove: a row's field, or Add itself.
  const [focus, setFocus] = useState<number | "add" | undefined>(undefined);
  useEffect(() => {
    if (focus === undefined) return;
    if (focus === "add") addButton.current?.focus();
    else inputs.current[focus]?.focus();
    setFocus(undefined);
  }, [focus]);

  const full = rows.length >= MAX_ALLOWED_ORIGINS;
  let host = publicUrl;
  try {
    host = new URL(publicUrl).host;
  } catch {
    // Shown as saved.
  }

  function add() {
    onChange([...rows, ""]);
    setFocus(rows.length);
  }

  function remove(index: number) {
    const next = rows.filter((_, i) => i !== index);
    onChange(next);
    setFocus(next.length === 0 ? "add" : Math.min(index, next.length - 1));
  }

  const listProblem = problem !== undefined && problem.row === undefined ? problem.text : undefined;
  return (
    <fieldset className="card settings-group" aria-describedby={`${id}-intro`}>
      <legend>Apps on other addresses</legend>
      <p id={`${id}-intro`} className="muted small group-note">
        Web apps served from another address of the same site as this server ({host}) can call it with the signed-in person&apos;s session once their address is listed here, such as https://app.example.org next to
        https://db.example.org. The same host on another port is the same site; a different IP address is a different site. In effect as soon as you save.
      </p>
      {rows.length === 0 ? (
        <p className="muted small group-note">No apps listed.</p>
      ) : (
        <ul className="origin-list" aria-label="App addresses">
          {rows.map((row, index) => {
            const saved = row.trim();
            const rowWarnings = warnings.filter((warning) => warning.origin === saved);
            const rowProblem = problem?.row === index ? problem.text : undefined;
            const describedBy = [rowWarnings.length > 0 ? `${id}-${index}-warnings` : "", rowProblem === undefined ? "" : `${id}-${index}-problem`].filter((x) => x !== "").join(" ");
            return (
              // Rows have no ID of their own; the index keeps each field's focus while typing.
              <li key={index} className="origin-row">
                <div className="origin-fields">
                  <input
                    ref={(element) => {
                      inputs.current[index] = element;
                    }}
                    type="url"
                    inputMode="url"
                    aria-label={`App address ${index + 1}`}
                    placeholder="https://app.example.org"
                    autoComplete="off"
                    spellCheck={false}
                    value={row}
                    aria-invalid={rowProblem === undefined ? undefined : true}
                    aria-describedby={describedBy === "" ? undefined : describedBy}
                    onChange={(event) => onChange(rows.map((text, i) => (i === index ? event.target.value : text)))}
                  />
                  <button type="button" className="button small-button" aria-label={saved === "" ? `Remove app address ${index + 1}` : `Remove ${saved}`} onClick={() => remove(index)}>
                    Remove
                  </button>
                </div>
                {rowWarnings.length === 0 ? null : (
                  <ul id={`${id}-${index}-warnings`} className="warning-list small">
                    {rowWarnings.map((warning) => (
                      <li key={warning.reason}>{warning.message}</li>
                    ))}
                  </ul>
                )}
                {rowProblem === undefined ? null : (
                  <div id={`${id}-${index}-problem`} className="field-error">
                    {rowProblem}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <div className="origin-add">
        <button ref={addButton} type="button" className="button small-button" disabled={full} aria-describedby={full ? `${id}-full` : undefined} onClick={add}>
          Add an app
        </button>
        {full ? (
          <span id={`${id}-full`} className="muted small">
            At most {MAX_ALLOWED_ORIGINS} addresses. Remove one to add another.
          </span>
        ) : null}
      </div>
      {listProblem === undefined ? null : <div className="field-error">{listProblem}</div>}
      <div className="origin-note small">
        <p>
          <strong>What listing an app means.</strong> Every script on that address acts as whoever is signed in to this server in the same browser, with all their rights: it can read and change everything they
          can. A security hole in the app is one here too. List only apps you run and trust, served over https.
        </p>
        <p>
          The address of each app is exact: https or http, the host name, and the port if it isn&apos;t the usual one. No path, and no *. This server&apos;s own address is always allowed and isn&apos;t listed. The
          server works under that one address only: another name for this server can&apos;t be listed here, and these admin pages don&apos;t work under one. Apps on another site can&apos;t use this server&apos;s
          sign-in yet.
        </p>
      </div>
    </fieldset>
  );
}
