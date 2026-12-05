import { NextResponse } from 'next/server';
import { ApiError, receiveWebhook, WEBHOOK_MAX_BODY_BYTES } from '@switchyard/api';
import { getDb } from '@/lib/db';
import { v1Error } from '@/lib/v1';

type Params = { params: Promise<{ id: string }> };

export const dynamic = 'force-dynamic';

export async function POST(req: Request, { params }: Params): Promise<Response> {
  try {
    if (Number(req.headers.get('content-length') ?? 0) > WEBHOOK_MAX_BODY_BYTES) throw new ApiError(413, 'The request body is larger than 256 KB.');
    const body = Buffer.from(await req.arrayBuffer());
    const run = await receiveWebhook(getDb(), (await params).id, body, req.headers);
    return NextResponse.json(run, { status: 202 });
  } catch (err) {
    if (err instanceof ApiError) return v1Error(err.status, err.message);
    console.error(err);
    return v1Error(500, 'The server could not complete the request.');
  }
}
