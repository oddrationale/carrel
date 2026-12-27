/**
 * Stands in for LangSmith's own client, in the web app and the Android app (vite.config.ts, metro.config.js).
 * LangGraph's client (chat.ts) brings it along and doesn't use it there. It is large, and partly for Node only.
 */
export class Client {}
export class RunTree {}
export const isRunTree = () => false;
export const isTraceableFunction = () => false;
export const getCurrentRunTree = () => undefined;
export const convertToDottedOrderFormat = () => {
  throw new Error('LangSmith’s client isn’t here.');
};
