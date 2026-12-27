import { defineSandbox } from 'managed-deepagents';
import { reaches } from '../audio';

const { AGENT_IMAGE_ID: snapshotId, CARREL_URL } = process.env;

/**
 * A small computer for each chat that works with files. LangSmith makes it at the first command or file, stops it after
 * 10 minutes without use and keeps its files. Carrel deletes it with the chat (deleteChat in the server).
 *
 * It holds no keys and reaches only the Carrel server, whose links bring files in and out, and what Carrel lets through
 * to the audio service (../audio.ts). A book can trick the programs that open it; whatever it does then stays in there.
 */
export const sandbox = defineSandbox({
  idleTtlSeconds: 600,
  deleteAfterStopSeconds: 0,
  defaultTimeout: 600,
  vCpus: 2,
  memBytes: 4294967296,
  fsCapacityBytes: 17179869184,
  // (In here because `mda` takes only fixed values above. Without an image the agent has no files, and all else works.)
  resolve: ({ thread }) => {
    if (!snapshotId || !CARREL_URL) return null;
    const { host, hostname } = new URL(CARREL_URL);
    return defineSandbox({
      snapshotId,
      // Whose it is. Carrel looks for those whose chat is gone (deleteLostComputers). This takes the `langsmith` in
      // package.json: without it, `mda` deploys an older one that leaves the labels out.
      labels: { 'carrel-server': host, ...(thread && { 'carrel-chat': thread.id }) },
      proxyConfig: reaches(thread?.id, hostname),
    });
  },
});
