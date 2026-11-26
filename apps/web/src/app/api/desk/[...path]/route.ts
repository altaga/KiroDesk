import { NextRequest } from "next/server";

import { proxyToEdgeApi } from "@/lib/bff";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// Streamed Kiro runs can last several minutes.
export const maxDuration = 300;

interface RouteParams {
  params: Promise<{ path: string[] }>;
}

export async function GET(request: NextRequest, { params }: RouteParams): Promise<Response> {
  const { path } = await params;
  return proxyToEdgeApi(request, path);
}

export async function POST(request: NextRequest, { params }: RouteParams): Promise<Response> {
  const { path } = await params;
  return proxyToEdgeApi(request, path);
}

export async function PUT(request: NextRequest, { params }: RouteParams): Promise<Response> {
  const { path } = await params;
  return proxyToEdgeApi(request, path);
}

export async function DELETE(request: NextRequest, { params }: RouteParams): Promise<Response> {
  const { path } = await params;
  return proxyToEdgeApi(request, path);
}
