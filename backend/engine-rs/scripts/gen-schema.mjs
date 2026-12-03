import { z } from 'zod';
import { workflowGraph, chaosSettings } from '@switchyard/shared';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

const graph = z.toJSONSchema(workflowGraph, { target: 'draft-7' });
delete graph.$schema;

for (const branch of graph.properties.nodes.items.oneOf) {
  const type = branch.properties.type.const;
  branch.title = `${cap(type)}Node`;
  branch.properties.config.title = `${cap(type)}Config`;
}
graph.properties.edges.items.title = 'WorkflowEdge';
graph.properties.nodes.items.title = 'WorkflowNode';

const chaos = z.toJSONSchema(chaosSettings, { target: 'draft-7' });
delete chaos.$schema;

const schema = {
  $schema: 'http://json-schema.org/draft-07/schema#',
  title: 'WorkflowGraph',
  ...graph,
  definitions: { ChaosSettings: { title: 'ChaosSettings', ...chaos } },
};

process.stdout.write(JSON.stringify(schema, null, 2) + '\n');
