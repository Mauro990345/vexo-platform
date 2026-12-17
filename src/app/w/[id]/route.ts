import { NextRequest, NextResponse } from "next/server";
import { PUBLIC_APP_URL } from "@/lib/public-url";
import { prisma } from "@/lib/prisma";
import { clinicMapLinks } from "@/lib/clinic-location";

export const dynamic = "force-dynamic";

// Link curto do Waze da clínica (coordenadas salvas ou busca pelo
// endereço), plano B em texto do cartão de endereço no Instagram. Mesmo
// padrão de /c/[id].
export async function GET(_req: NextRequest, { params }: { params: { id: string } }) {
  const appUrl = PUBLIC_APP_URL;
  const clinic = await prisma.clinic.findUnique({
    where: { id: params.id },
    select: { address: true, googleMapsUrl: true, googleMapsLat: true, googleMapsLng: true },
  });
  const links = clinic ? clinicMapLinks(clinic) : null;
  if (!links) return NextResponse.redirect(`${appUrl}/login`, 302);
  return NextResponse.redirect(links.waze, 302);
}
