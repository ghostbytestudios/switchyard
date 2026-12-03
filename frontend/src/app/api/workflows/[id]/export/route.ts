import { NextResponse } from 'next/server';
import { exportWorkflow } from '@switchyard/api';
import { getCtx, route } from '@/lib/server';

type Params = { params: Promise<{ id: string }> };

export const GET = route(async (_req: Request, { params }: Params) => {
  const data = await exportWorkflow(await getCtx(), (await params).id);
  const filename = data.name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  return new NextResponse(JSON.stringify(data, null, 2), {
    headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="${filename}.json"` },
  });
});
