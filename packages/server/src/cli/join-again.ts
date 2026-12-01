// cromdb-server join-again: after a join was refused, or to ask another
// server, the joining server asks again when it next starts. Only with the
// server stopped, like every command that writes the server database.

import { createLevel4Driver } from "@cromdb/driver-level-4";
import { dataPaths } from "../data-dir.js";
import { readJoinRecord } from "../peers/joiner.js";
import { checkUrl } from "../settings.js";
import { ServerDb } from "../store/server-db.js";
import { CommandError, type Io } from "./io.js";

export async function joinAgain(io: Io, dataDir: string, address: string | undefined): Promise<number> {
  let checked: string | undefined;
  if (address !== undefined) {
    const url = checkUrl(address, "--join");
    if (!url.ok) throw new CommandError(url.problem);
    checked = url.value;
  }
  const driver = createLevel4Driver();
  try {
    const serverDb = await ServerDb.open(driver, dataPaths(dataDir).serverDb);
    try {
      const content = serverDb.join;
      if (content === undefined) throw new CommandError("This server isn't joining a deployment: it has joined one, or was set up as a new one.");
      const record = readJoinRecord(content);
      if (record.state === "approved") throw new CommandError("The join was approved already: start the server to finish it.");
      const target = checked ?? record.address;
      await serverDb.saveJoin({ ...content, address: target, state: "asking", requestId: null, reason: null, peer: null, approval: null });
      io.out(`The server asks ${target} to join its deployment when it starts.`);
    } finally {
      await serverDb.close();
    }
  } finally {
    await driver.shutdown();
  }
  return 0;
}
