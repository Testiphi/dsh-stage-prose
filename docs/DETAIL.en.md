## What did all those file reads turn up?

You asked DSH why a request still runs three times with retries turned off. With Stage Prose, you might see this in chat while the investigation continues.

> The config sets retries to 0, but the loader replaces 0 with the default of 2.

**No need to type “continue”.** The model can go straight on to check the request loop. When the task ends, the updates fold away with the tool log, leaving the fix in view.

### Make it yours

Stage Prose prompts the model to share a finding, a result or a blocker between tool calls. It makes no extra model calls for summaries.

- For earlier updates, open **Settings → Stage Prose** and try 3 silent steps instead of the default 6.
- For a quiet turn, ask for the final answer only.
- To keep updates visible, turn on **Keep stage text after completion**.

[Full guide](https://github.com/Testiphi/dsh-stage-prose#readme) · [Report an issue](https://github.com/Testiphi/dsh-stage-prose/issues)
