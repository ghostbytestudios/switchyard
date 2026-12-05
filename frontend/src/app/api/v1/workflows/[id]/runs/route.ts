import { NextResponse } from 'next/server';
import { listPublicRuns, runIsActive, startPublicRunAndWait } from '@switchyard/api';
import { maxWaitSeconds, numberParam, v1, v1Body } from '@/lib/v1';

type Params = { id: string };

export const dynamic = 'force-dynamic';

export const GET = v1<Params>(async (ctx, req, { id }) => ({ runs: await listPublicRuns(ctx, id, numberParam(req, 'limit')) }));

export const POST = v1<Params>(async (ctx, req, { id }) => {
  const run = await startPublicRunAndWait(ctx, id, await v1Body(req), maxWaitSeconds(), req.signal);
  return NextResponse.json(run, { status: runIsActive(run.status) ? 202 : 200 });
});
