import { defineIdentity } from 'managed-deepagents';

/** Only a Carrel server calls the agent. It proves itself with MDA_INGRESS_SECRET and says for which person it asks. */
export const identity = defineIdentity({ auth: 'backend' });
