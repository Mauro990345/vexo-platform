import { NextResponse, type NextRequest } from "next/server";
import { PUBLIC_APP_URL, PUBLIC_LINK_PATH } from "@/lib/public-url";

// Links públicos já enviados com o endereço antigo do Railway
// (*.up.railway.app) continuam funcionando: redirecionam (308) para o mesmo
// caminho no domínio próprio. Só os caminhos de PUBLIC_LINK_PATH — CRM,
// login, /api (OAuth, webhook) e páginas legais ficam onde estão.
export function middleware(req: NextRequest) {
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase();
  if (!host.endsWith(".up.railway.app") || !PUBLIC_LINK_PATH.test(req.nextUrl.pathname)) return NextResponse.next();
  return NextResponse.redirect(`${PUBLIC_APP_URL}${req.nextUrl.pathname}${req.nextUrl.search}`, 308);
}

export const config = {
  matcher: ["/conectar/:path*", "/briefing/:path*", "/acesso/:path*", "/acesso-fila/:path*", "/relatorio/:path*", "/c/:path*", "/m/:path*", "/w/:path*"],
};
