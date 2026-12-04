import { redirect } from 'next/navigation';
import { listConnections, listCustomTools, listMcpServers, workspaceExternal } from '@switchyard/api';
import { AppShell } from '@/components/AppShell';
import { ConnectionsManager } from '@/components/ConnectionsManager';
import { CustomToolsManager } from '@/components/CustomToolsManager';
import { McpServersManager } from '@/components/McpServersManager';
import { getCtx, tryGetSession } from '@/lib/server';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Connectors' };

export default async function ConnectorsPage() {
  const session = await tryGetSession();
  if (!session) redirect('/login');
  const ctx = await getCtx(session);
  const [connections, tools, servers, external] = await Promise.all([listConnections(ctx), listCustomTools(ctx), listMcpServers(ctx), workspaceExternal(ctx)]);
  const connectionOptions = connections.map((c) => ({ id: c.id, name: c.name, host: c.host }));
  const canManage = session.active.role === 'owner' && external;

  return (
    <AppShell session={session} section="Connectors">
      <main className="page">
        <section aria-labelledby="connections-h" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <h1 id="connections-h" style={{ fontSize: 20 }}>Connections in {session.active.name}</h1>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            A connection holds the secret for one API host. An HTTP request node adds the secret to its request.{' '}
            {external ? (session.active.role === 'owner' ? '' : 'Only an owner can add or remove a connection.') : 'Connectors are off in the demo workspace. Sign in to use them in your own workspace.'}
          </p>
          <ConnectionsManager connections={connections} canManage={canManage} />
        </section>
        <section aria-labelledby="tools-h" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 32 }}>
          <h2 id="tools-h" style={{ fontSize: 18 }}>Custom tools</h2>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            A custom tool lets an agent or a tool node call your API. Each tool shows in the tool list of the builder.
          </p>
          <CustomToolsManager tools={tools} connections={connectionOptions} canManage={canManage} />
        </section>
        <section aria-labelledby="mcp-h" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 32 }}>
          <h2 id="mcp-h" style={{ fontSize: 18 }}>MCP servers</h2>
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            An MCP server gives a set of tools through the Model Context Protocol. Agents and tool nodes can call these tools.
          </p>
          <McpServersManager
            servers={servers.map((s) => ({ ...s, tools: s.tools.map((t) => ({ name: t.name, description: t.description })) }))}
            connections={connectionOptions}
            canManage={canManage}
          />
        </section>
      </main>
    </AppShell>
  );
}
