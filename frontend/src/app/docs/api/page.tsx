import { headers } from 'next/headers';
import { Fragment } from 'react';
import { openApiDocument } from '@switchyard/api';
import { Logo } from '@/components/icons';
import { publicOrigin, referenceModel } from '@/lib/api-reference';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'API reference',
  description: 'The Switchyard REST API: start workflow runs, wait for results, read events and answer approvals.',
};

function Inline({ text }: { text: string }) {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).filter(Boolean);
  return (
    <>
      {parts.map((part, index) => {
        if (part.startsWith('`')) return <code key={index}>{part.slice(1, -1)}</code>;
        if (part.startsWith('**')) return <strong key={index}>{part.slice(2, -2)}</strong>;
        return <Fragment key={index}>{part}</Fragment>;
      })}
    </>
  );
}

export default async function ApiReferencePage() {
  const origin = publicOrigin(await headers(), 'http://localhost:3000');
  const reference = referenceModel(openApiDocument(origin));

  return (
    <main className="legal">
      <article className="legal-doc api-doc" aria-labelledby="api-h">
        <a href="/workflows" className="auth-brand legal-brand">
          <Logo size={28} />
          <span>switchyard</span>
        </a>
        <h1 id="api-h" className="legal-title">{reference.title}</h1>
        <p className="muted legal-date">
          Version {reference.version} · <a href="/api/v1/openapi.json">OpenAPI document</a> · <a href="/api-keys">API keys</a>
        </p>
        {reference.intro.map((paragraph) => (
          <p key={paragraph}><Inline text={paragraph} /></p>
        ))}
        <p>The base URL is <code>{reference.server}</code>.</p>

        <nav aria-label="Operations" className="api-toc">
          <ul>
            {reference.groups.flatMap((group) =>
              group.operations.map((operation) => (
                <li key={operation.id}>
                  <a href={`#${operation.id}`}>
                    <span className={`api-method api-${operation.method.toLowerCase()}`}>{operation.method}</span>
                    <code>{operation.path}</code>
                    <span>{operation.summary}</span>
                  </a>
                </li>
              )),
            )}
          </ul>
        </nav>

        {reference.groups.map((group) => (
          <section key={group.tag} aria-labelledby={`group-${group.tag}`}>
            <h2 id={`group-${group.tag}`}>{group.tag}</h2>
            <p>{group.description}</p>
            {group.operations.map((operation) => (
              <section key={operation.id} id={operation.id} className="api-op" aria-labelledby={`${operation.id}-h`}>
                <h3 id={`${operation.id}-h`}>{operation.summary}</h3>
                <p className="api-line">
                  <span className={`api-method api-${operation.method.toLowerCase()}`}>{operation.method}</span>
                  <code>{operation.path}</code>
                </p>
                {operation.description.map((paragraph) => (
                  <p key={paragraph}><Inline text={paragraph} /></p>
                ))}
                {operation.parameters.length > 0 && (
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">Parameter</th>
                        <th scope="col">In</th>
                        <th scope="col">Type</th>
                        <th scope="col">Description</th>
                      </tr>
                    </thead>
                    <tbody>
                      {operation.parameters.map((parameter) => (
                        <tr key={parameter.name}>
                          <td><code>{parameter.name}</code>{parameter.required ? ' (necessary)' : ''}</td>
                          <td>{parameter.in}</td>
                          <td>{parameter.type}</td>
                          <td><Inline text={parameter.description} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {operation.body && (
                  <>
                    <h4>Request body{operation.body.required ? '' : ' (optional)'}</h4>
                    <pre><code>{operation.body.example}</code></pre>
                  </>
                )}
                <h4>Example</h4>
                <pre><code>{operation.curl}</code></pre>
                <h4>Responses</h4>
                {operation.responses.map((response) => (
                  <details key={response.status} open={response.status === operation.responses[0]?.status}>
                    <summary>
                      <span className={`api-status api-status-${response.status[0]}`}>{response.status}</span> {response.description}
                    </summary>
                    {response.example && <pre><code>{response.example}</code></pre>}
                  </details>
                ))}
              </section>
            ))}
          </section>
        ))}

        <section aria-labelledby="schemas-h">
          <h2 id="schemas-h">Objects</h2>
          {reference.schemas.map((schema) => (
            <section key={schema.name} id={`schema-${schema.name}`} className="api-op">
              <h3>{schema.name}</h3>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">Type</th>
                    <th scope="col">Description</th>
                  </tr>
                </thead>
                <tbody>
                  {schema.fields.map((field) => (
                    <tr key={field.name}>
                      <td><code>{field.name}</code>{field.required ? '' : ' (optional)'}</td>
                      <td>{field.type}</td>
                      <td><Inline text={field.description} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          ))}
        </section>
      </article>
    </main>
  );
}
