// What a server waiting to join a deployment shows, to anyone, before there
// is anyone to log in: its own name and key fingerprint, the server it asked
// with that server's fingerprint, and how the request stands. A server
// admin of the other server compares the two fingerprints with what its
// Servers page shows before approving. Asked again every POLL_MS; once the
// join is done, the page loads again as the server's usual page.

import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client.ts";
import type { Schemas } from "../api/schema.ts";
import { errorMessage, formatMoment } from "./format.ts";

export const POLL_MS = 3000;

type Joining = Schemas["Joining"];

const STATE_TEXT: Record<Joining["state"], (asked: string) => string> = {
  asking: (asked) => `Sending a request to join to ${asked}.`,
  waiting: (asked) => `Waiting for a server admin of ${asked} to approve it, on that server's Servers page.`,
  refused: (asked) => `${asked} refused to let this server join.`,
  approved: (asked) => `Approved by ${asked}. Copying the directory of people; logins open in a moment.`,
};

export function JoiningScreen({ reload = () => window.location.reload() }: { reload?: () => void }) {
  const [joining, setJoining] = useState<Joining | undefined>(undefined);
  const [problem, setProblem] = useState<string | undefined>(undefined);

  useEffect(() => {
    let live = true;
    const ask = async () => {
      try {
        const { data } = await api("getJoining", {});
        if (!live) return;
        setJoining(data);
        setProblem(undefined);
      } catch (error) {
        if (!live) return;
        // Joined: the server serves its usual page now.
        if (error instanceof ApiError && error.code === "NOT_FOUND") reload();
        else setProblem(errorMessage(error));
      }
    };
    void ask();
    const timer = setInterval(() => void ask(), POLL_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [reload]);

  useEffect(() => {
    document.title = joining === undefined ? "CromDB: joining" : `${joining.server.name}: joining`;
  }, [joining]);

  if (joining === undefined) {
    return (
      <main className="center-page" aria-busy={problem === undefined}>
        {problem === undefined ? <p className="muted">Loading…</p> : <p role="alert">{problem}</p>}
      </main>
    );
  }
  const asked = joining.joining.name ?? joining.joining.address;
  return (
    <main className="center-page">
      <div className="card narrow joining">
        <div className="brand">CromDB</div>
        <h1>{joining.server.name} is joining a deployment</h1>
        <p role="status" className={joining.state === "refused" ? "error" : undefined}>
          {STATE_TEXT[joining.state](asked)}
        </p>
        {joining.state === "refused" ? (
          <p className="muted small">
            {joining.reason ?? ""} To ask again, stop the server and run "cromdb-server join-again", or set it up again. Logins stay closed until it joins.
          </p>
        ) : (
          <p className="muted small">Asking since {formatMoment(joining.since)}. Nobody can log in here until it has joined.</p>
        )}
        <dl className="fingerprints">
          <dt>This server</dt>
          <dd>
            {joining.server.name}, {joining.server.publicUrl}
            <div className="mono">{joining.server.fingerprint}</div>
          </dd>
          <dt>Asked</dt>
          <dd>
            {joining.joining.name === null ? joining.joining.address : `${joining.joining.name}, ${joining.joining.address}`}
            <div className="mono">{joining.joining.fingerprint ?? "Not known yet: it hasn't answered."}</div>
          </dd>
        </dl>
        <p className="muted small">A server admin there approves this server only if its Servers page shows the same two fingerprints.</p>
        {joining.lastError !== null ? (
          <p className="error small" role="alert">
            {joining.lastError}
          </p>
        ) : null}
      </div>
    </main>
  );
}
