# Carrel skills

Skills tell an AI agent how to do a piece of work with Carrel's MCP tools. Each folder is one skill in the
[Agent Skills](https://agentskills.io) format: a `SKILL.md`, plus `references/` it reads when needed.

The Carrel server offers them to connected agents over MCP. Agents that don't load skills from a server can get
the same folders as a zip from `/api/v1/skills.zip`, with their access token or with the hour-long link that
`get_download_links` gives.

Rules for skills here:

- Work without `allowed-tools` and `!` commands; skills served over MCP don't get them.
- Say what any script needs (for example ffmpeg or a Python package). Scripts run where the agent runs.
- Scripts use Python's standard library, plus ffmpeg for audio, so there's nothing to install. They take Carrel's
  *work file* for an edition (`get_download_links`) instead of splitting the EPUB or adding up track lengths.
- Before paid work, estimate the cost, ask, and record it in `cost_usd` when saving. Suggest a service and let the
  user pick another. Keys come from the environment or a file, never from the chat.
- Keep to the reader's place unless they ask to go past it.
