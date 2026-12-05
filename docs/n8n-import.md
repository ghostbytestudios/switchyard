# Import from n8n

**Import JSON** on the Workflows page accepts a workflow file from n8n. In n8n, open the workflow menu and select **Download**. Then select the file in Switchyard.

The browser converts the file. Before the import, a dialog shows these lists:

- The nodes that have no equivalent.
- The checks to do after the import.
- The nodes that the import converted.

Switchyard makes the workflow only after you select **Import workflow**. The import then uses the same checks as a save.

## Nodes that the import converts

| n8n node | Switchyard node |
| --- | --- |
| Manual Trigger, Chat Trigger, Execute Workflow Trigger | Trigger, manual |
| Webhook, Form Trigger | Trigger, webhook |
| Schedule Trigger, Cron, Interval | Schedule. The import writes a cron expression and uses the time zone of the workflow. |
| A trigger of an app, for example Gmail Trigger | Trigger, webhook. Send the event to the webhook of the workflow. |
| HTTP Request | HTTP request, with the method, URL, query, headers, body, retries and timeout |
| AI Agent, Basic LLM Chain, the OpenAI, Anthropic, Gemini and Ollama message nodes, Summarization Chain, Information Extractor, Sentiment Analysis | Agent, with the prompt and the system message |
| Text Classifier | Model router. Each category becomes a route. |
| If | Router with the routes `true` and `false` |
| Switch | Router with one route for each rule |
| Filter | Router with the routes `kept` and `discarded` |
| Respond to Webhook | Output |
| Sticky Note | Note |
| A chat model that connects to an agent | It becomes the model setting of the agent. You select the model. |

A node with an error output in n8n keeps that output. The import connects it to the "on error" output of the Switchyard node.

## Nodes that have no equivalent

All other nodes have no equivalent, for example app nodes, Edit Fields, Code, Merge, Wait and Loop Over Items. For each of these nodes, the import does this:

- It puts a note at the position of the node. The note gives the name and the type of the n8n node.
- It connects the node before to the node after, so that the workflow stays in one piece.
- It shows the node in the dialog with a recommendation.

Tools, memory and output parsers of an agent have no node in Switchyard. The dialog and the **Import report** note list them.

## Other changes

- **One start node.** A Switchyard workflow has one start node. If the n8n workflow has more, the import keeps a schedule first, then a webhook, then a different trigger. The nodes after the other triggers start from the start node that the import kept.
- **Loops.** The import removes a connection that makes a loop, and it tells you. Use a for-each node or a loop node to repeat steps.
- **Expressions.** The import converts a reference to a field, such as `{{ $json.name }}` or `{{ $('Node').item.json.name }}`, to a Switchyard template. A different expression, such as a function call, stays in the text as `[n8n expression: ...]`. Write a Switchyard template in its place.
- **Credentials.** A file from n8n does not contain secrets. For an HTTP request, make a connection on the Connectors page and select it in the node. For an agent, select a model.
- **Layout.** n8n draws a workflow from left to right. Switchyard draws it from top to bottom, so the import turns the layout.

The import accepts a maximum of 300 nodes.
