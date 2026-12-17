"use client";

import { createContext, useContext, useState } from "react";
import type { AccountType, BriefingRevenueRange, BriefingVexoGoal } from "@prisma/client";
import { WhatsappNumberList } from "@/components/WhatsappNumberList";
import { Button } from "@/components/Button";
import { submitBriefing, type BriefingFormInput } from "@/app/briefing/[token]/actions";
import { updateBriefingByAdmin } from "@/app/crm/clinicas/[id]/briefing/actions";
import {
  BRAZIL_STATES,
  buildBriefingAddressLine,
  formatPhoneInput,
  parseBriefingAddress,
  parseBriefingWhatsapps,
  sameWhatsappNumbers,
  formatZip,
  getBriefingCopy,
  lookupZip,
  onlyDigits,
  type BriefingAddressInput,
} from "@/lib/briefing";

export type InitialBriefing = {
  flagshipService: string;
  currentlyAdvertises: boolean;
  advertisingMonthlySpend: string;
  revenueRange: BriefingRevenueRange;
  whatTried: string;
  hasSecretary: boolean;
  aiPersonaName: string;
  competitorInstagram1: string;
  competitorInstagram2: string;
  vexoGoal: BriefingVexoGoal;
  vexoGoalOther: string;
  averageTicket: string;
  address: BriefingAddressInput;
  whatsapps: string[];
} | null;

const EMPTY_ADDRESS: BriefingAddressInput = {
  zip: "",
  street: "",
  number: "",
  complement: "",
  district: "",
  city: "",
  state: "",
};

const REVENUE_RANGE_OPTIONS: { value: BriefingRevenueRange; label: string }[] = [
  { value: "UNDER_20K", label: "Até R$ 20 mil" },
  { value: "FROM_20K_TO_50K", label: "R$ 20 mil – R$ 50 mil" },
  { value: "FROM_50K_TO_100K", label: "R$ 50 mil – R$ 100 mil" },
  { value: "OVER_100K", label: "Acima de R$ 100 mil" },
];

// Formulário de briefing de onboarding — sem login, chamado direto da
// página pública /briefing/[token] (ver page.tsx e actions.ts). Estado
// controlado local (não FormData) porque várias perguntas têm um campo
// condicional que só aparece dependendo da resposta anterior (valor de
// publicidade só quando "Sim", texto do "Outro" só quando esse objetivo é
// escolhido) — mais simples de expressar com useState do que lendo
// FormData espalhado.
//
// `initial` vem preenchido quando a clínica já respondeu antes (reabriu o
// mesmo link) — reenviar SOBRESCREVE a resposta anterior, sem histórico
// (ver comentário no schema, model Briefing).
//
// `admin`: mesmo formulário, compacto, na aba Briefing do admin (corrigir
// respostas). Endereço e WhatsApp só vão para a conta se o admin mexeu neles
// e o valor muda — com confirmação antes de salvar.
type AdminMode = {
  clinicId: string;
  currentAddress: string | null;
  currentWhatsapps: string[];
  onCancel: () => void;
  onSaved: () => void;
};

export function BriefingForm({
  token,
  accountType,
  initial,
  admin,
}: {
  token?: string;
  accountType: AccountType;
  initial: InitialBriefing;
  admin?: AdminMode;
}) {
  const copy = getBriefingCopy(accountType);
  const inputClass = admin ? ADMIN_INPUT_CLASS : PUBLIC_INPUT_CLASS;
  const [addressDirty, setAddressDirty] = useState(false);
  const [whatsappDirty, setWhatsappDirty] = useState(false);
  // No admin, endereço/WhatsApp intocados não travam o salvar das outras respostas.
  const addressRequired = accountType !== "STORE" && (!admin || addressDirty);
  const whatsappRequired = !admin || whatsappDirty;
  const [flagshipService, setFlagshipService] = useState(initial?.flagshipService ?? "");
  const [currentlyAdvertises, setCurrentlyAdvertises] = useState<boolean | null>(
    initial?.currentlyAdvertises ?? null
  );
  const [advertisingMonthlySpend, setAdvertisingMonthlySpend] = useState(initial?.advertisingMonthlySpend ?? "");
  const [revenueRange, setRevenueRange] = useState<BriefingRevenueRange | null>(initial?.revenueRange ?? null);
  const [whatTried, setWhatTried] = useState(initial?.whatTried ?? "");
  const [hasSecretary, setHasSecretary] = useState<boolean | null>(initial?.hasSecretary ?? null);
  const [aiPersonaName, setAiPersonaName] = useState(initial?.aiPersonaName ?? "");
  const [competitorInstagram1, setCompetitorInstagram1] = useState(initial?.competitorInstagram1 ?? "");
  const [competitorInstagram2, setCompetitorInstagram2] = useState(initial?.competitorInstagram2 ?? "");
  const [vexoGoal, setVexoGoal] = useState<BriefingVexoGoal | null>(initial?.vexoGoal ?? null);
  const [vexoGoalOther, setVexoGoalOther] = useState(initial?.vexoGoalOther ?? "");
  const [averageTicket, setAverageTicket] = useState(initial?.averageTicket ?? "");
  const [address, setAddress] = useState<BriefingAddressInput>(initial?.address ?? EMPTY_ADDRESS);
  const [whatsapps, setWhatsapps] = useState<string[]>((initial?.whatsapps ?? []).map(formatPhoneInput));
  const [zipStatus, setZipStatus] = useState<"idle" | "loading" | "notFound">("idle");

  function setAddressField(field: keyof BriefingAddressInput, value: string) {
    setAddressDirty(true);
    setAddress((prev) => ({ ...prev, [field]: value }));
  }

  function changeWhatsapps(values: string[]) {
    setWhatsappDirty(true);
    setWhatsapps(values);
  }

  // CEP completo: busca no ViaCEP e preenche só o que veio; tudo continua
  // editável e, se a busca falhar, o cliente preenche à mão.
  async function handleZipChange(raw: string) {
    const zip = formatZip(raw);
    setAddressField("zip", zip);
    if (onlyDigits(zip).length !== 8) {
      setZipStatus("idle");
      return;
    }
    setZipStatus("loading");
    const found = await lookupZip(zip);
    if (!found) {
      setZipStatus("notFound");
      return;
    }
    setZipStatus("idle");
    setAddress((prev) => ({
      ...prev,
      street: found.street || prev.street,
      district: found.district || prev.district,
      city: found.city || prev.city,
      state: found.state || prev.state,
    }));
  }

  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (currentlyAdvertises === null || revenueRange === null || hasSecretary === null || vexoGoal === null) {
      setError("Preencha todas as perguntas obrigatórias antes de enviar.");
      return;
    }

    setPending(true);
    setError(null);
    try {
      const input: BriefingFormInput = {
        flagshipService,
        currentlyAdvertises,
        advertisingMonthlySpend,
        revenueRange,
        whatTried,
        hasSecretary,
        aiPersonaName,
        competitorInstagram1,
        competitorInstagram2,
        vexoGoal,
        vexoGoalOther,
        averageTicket,
        address,
        whatsapps,
      };
      if (admin) {
        await saveAsAdmin(admin, input);
        return;
      }
      const result = await submitBriefing(token ?? "", input);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone(true);
    } finally {
      setPending(false);
    }
  }

  async function saveAsAdmin(mode: AdminMode, input: BriefingFormInput) {
    // Muda a conta? Valor inválido segue sem pergunta (o servidor devolve o erro).
    const addr = parseBriefingAddress(input.address, accountType === "CLINIC");
    const newLine = addr.ok && addr.address ? buildBriefingAddressLine(addr.address) : null;
    const addressChanges = addressDirty && (!addr.ok || newLine !== (mode.currentAddress?.trim() || null));
    const wa = parseBriefingWhatsapps(input.whatsapps, accountType);
    const whatsappChanges = whatsappDirty && (!wa.ok || !sameWhatsappNumbers(wa.numbers, mode.currentWhatsapps));

    const touched = [addressChanges && addr.ok && "o endereço", whatsappChanges && wa.ok && "o WhatsApp"].filter(Boolean);
    if (touched.length && !window.confirm(`Isto também altera ${touched.join(" e ")} da conta. Salvar?`)) return;

    const result = await updateBriefingByAdmin(mode.clinicId, input, { address: addressChanges, whatsapps: whatsappChanges });
    if (!result.ok) {
      setError(result.error);
      return;
    }
    mode.onSaved();
  }

  if (done) {
    return (
      <div className="text-center">
        <h2 className="text-base font-semibold">Respostas enviadas!</h2>
        <p className="mt-2 text-sm text-vexo-muted">
          Obrigado por preencher. Já pode fechar esta página — a equipe da VEXO vai usar essas
          respostas pra configurar tudo.
        </p>
      </div>
    );
  }

  return (
    <CompactContext.Provider value={Boolean(admin)}>
    <form onSubmit={handleSubmit} className={`${admin ? "space-y-3" : "space-y-5"} text-left`}>
      <Field label={copy.flagship}>
        <input
          type="text"
          value={flagshipService}
          onChange={(e) => setFlagshipService(e.target.value)}
          required
          className={inputClass}
        />
      </Field>

      <Field label={copy.averageTicket}>
        <input
          type="text"
          value={averageTicket}
          onChange={(e) => setAverageTicket(e.target.value)}
          placeholder="Valor aproximado"
          required
          className={inputClass}
        />
      </Field>

      <Field label="Você investe atualmente em publicidade?">
        <YesNo value={currentlyAdvertises} onChange={setCurrentlyAdvertises} name="currentlyAdvertises" />
        {currentlyAdvertises && (
          <input
            type="text"
            value={advertisingMonthlySpend}
            onChange={(e) => setAdvertisingMonthlySpend(e.target.value)}
            placeholder="Quanto por mês, aproximadamente?"
            className={`${inputClass} mt-2`}
          />
        )}
      </Field>

      <Field label={copy.revenue}>
        <div className="space-y-1.5">
          {REVENUE_RANGE_OPTIONS.map((opt) => (
            <RadioOption
              key={opt.value}
              name="revenueRange"
              label={opt.label}
              checked={revenueRange === opt.value}
              onChange={() => setRevenueRange(opt.value)}
            />
          ))}
        </div>
      </Field>

      <Field label="O que você já tentou pra atrair clientes que não deu certo?">
        <input
          type="text"
          value={whatTried}
          onChange={(e) => setWhatTried(e.target.value)}
          required
          className={inputClass}
        />
      </Field>

      <Field label={copy.hasSecretary}>
        <YesNo value={hasSecretary} onChange={setHasSecretary} name="hasSecretary" />
      </Field>

      <Field label="Que nome você quer que a IA use ao falar com seus seguidores?">
        <input
          type="text"
          value={aiPersonaName}
          onChange={(e) => setAiPersonaName(e.target.value)}
          required
          className={inputClass}
        />
      </Field>

      <Field label="@ do Instagram de dois concorrentes seus">
        <div className="space-y-1.5">
          <input
            type="text"
            value={competitorInstagram1}
            onChange={(e) => setCompetitorInstagram1(e.target.value)}
            placeholder="@primeiro concorrente"
            className={inputClass}
          />
          <input
            type="text"
            value={competitorInstagram2}
            onChange={(e) => setCompetitorInstagram2(e.target.value)}
            placeholder="@segundo concorrente"
            className={inputClass}
          />
        </div>
      </Field>

      <Field label="Qual o objetivo principal com a VEXO?">
        <div className="space-y-1.5">
          {copy.goals.map((opt) => (
            <RadioOption
              key={opt.value}
              name="vexoGoal"
              label={opt.label}
              checked={vexoGoal === opt.value}
              onChange={() => setVexoGoal(opt.value)}
            />
          ))}
        </div>
        {vexoGoal === "OTHER" && (
          <input
            type="text"
            value={vexoGoalOther}
            onChange={(e) => setVexoGoalOther(e.target.value)}
            placeholder="Qual?"
            className={`${inputClass} mt-2`}
          />
        )}
      </Field>

      <fieldset className="space-y-2">
        <legend className={admin ? "mb-1 text-xs font-medium text-vexo-muted" : "mb-1.5 text-sm font-medium text-vexo-fg"}>
          {copy.addressTitle}
        </legend>
        {admin && addressDisplayHint(admin.currentAddress, initial?.address)}
        <div className="grid grid-cols-3 gap-2">
          <input
            type="text"
            inputMode="numeric"
            autoComplete="postal-code"
            value={address.zip}
            onChange={(e) => handleZipChange(e.target.value)}
            placeholder="CEP"
            aria-label="CEP"
            required={addressRequired}
            className={`${inputClass} col-span-2 sm:col-span-1`}
          />
          <p className="col-span-1 self-center text-xs text-vexo-muted sm:col-span-2">
            {zipStatus === "loading"
              ? "Buscando..."
              : zipStatus === "notFound"
                ? "CEP não encontrado — preencha à mão."
                : ""}
          </p>
        </div>
        <input
          type="text"
          autoComplete="address-line1"
          value={address.street}
          onChange={(e) => setAddressField("street", e.target.value)}
          placeholder="Rua"
          aria-label="Rua"
          required={addressRequired}
          className={inputClass}
        />
        <div className="grid grid-cols-2 gap-2">
          <input
            type="text"
            value={address.number}
            onChange={(e) => setAddressField("number", e.target.value)}
            placeholder="Número"
            aria-label="Número"
            required={addressRequired}
            className={inputClass}
          />
          <input
            type="text"
            autoComplete="address-line2"
            value={address.complement}
            onChange={(e) => setAddressField("complement", e.target.value)}
            placeholder="Complemento (opcional)"
            aria-label="Complemento"
            className={inputClass}
          />
        </div>
        <input
          type="text"
          value={address.district}
          onChange={(e) => setAddressField("district", e.target.value)}
          placeholder="Bairro"
          aria-label="Bairro"
          required={addressRequired}
          className={inputClass}
        />
        <div className="grid grid-cols-[1fr_5.5rem] gap-2">
          <input
            type="text"
            autoComplete="address-level2"
            value={address.city}
            onChange={(e) => setAddressField("city", e.target.value)}
            placeholder="Cidade"
            aria-label="Cidade"
            required={addressRequired}
            className={inputClass}
          />
          <select
            value={address.state}
            onChange={(e) => setAddressField("state", e.target.value)}
            aria-label="Estado (UF)"
            required={addressRequired}
            className={inputClass}
          >
            <option value="">UF</option>
            {BRAZIL_STATES.map((uf) => (
              <option key={uf} value={uf}>
                {uf}
              </option>
            ))}
          </select>
        </div>
      </fieldset>

      <Field label={copy.whatsapp}>
        {accountType === "STORE" ? (
          <WhatsappNumberList
            initial={whatsapps}
            placeholder="(11) 99999-9999"
            inputClassName={inputClass}
            format={formatPhoneInput}
            onChange={changeWhatsapps}
            addLabel={admin ? "Adicionar número" : "Adicionar outro número"}
            requireFirst={whatsappRequired}
          />
        ) : (
          <input
            type="tel"
            inputMode="tel"
            autoComplete="tel-national"
            value={whatsapps[0] ?? ""}
            onChange={(e) => changeWhatsapps([formatPhoneInput(e.target.value)])}
            placeholder="(11) 99999-9999"
            required={whatsappRequired}
            className={inputClass}
          />
        )}
      </Field>

      {error && (
        <p className="rounded-lg border border-vexo-error/30 bg-vexo-error/10 p-2 text-xs text-vexo-error">
          {error}
        </p>
      )}

      {admin ? (
        <div className="flex gap-2">
          <Button type="submit" variant="primary" disabled={pending}>
            {pending ? "Salvando..." : "Salvar"}
          </Button>
          <Button variant="ghost" onClick={admin.onCancel} disabled={pending}>
            Cancelar
          </Button>
        </div>
      ) : (
        <button
          type="submit"
          disabled={pending}
          className="w-full rounded-lg bg-vexo-accent px-3 py-2.5 text-sm font-medium text-vexo-accentFg transition hover:opacity-90 disabled:opacity-50"
        >
          {pending ? "Enviando..." : initial ? "Reenviar respostas" : "Enviar respostas"}
        </button>
      )}
    </form>
    </CompactContext.Provider>
  );
}

const PUBLIC_INPUT_CLASS =
  "w-full rounded-lg border border-vexo-border bg-vexo-bg px-3 py-2 text-sm outline-none focus:border-vexo-accent";
const ADMIN_INPUT_CLASS =
  "w-full rounded-lg border border-vexo-border bg-vexo-bg px-2.5 py-1.5 text-xs outline-none focus:border-vexo-accent";

// Versão compacta (aba Briefing do admin) dos rótulos e opções.
const CompactContext = createContext(false);

// Endereço da conta fora do formato que o formulário entende: mostra o atual
// para o admin redigitar nos campos.
function addressDisplayHint(current: string | null, parsed: BriefingAddressInput | undefined) {
  if (!current?.trim() || parsed?.street) return null;
  return <p className="text-caption text-vexo-muted">Endereço atual da conta: {current}</p>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const compact = useContext(CompactContext);
  return (
    <div>
      <label className={compact ? "mb-1 block text-xs font-medium text-vexo-muted" : "mb-1.5 block text-sm font-medium text-vexo-fg"}>
        {label}
      </label>
      {children}
    </div>
  );
}

function RadioOption({
  name,
  label,
  checked,
  onChange,
}: {
  name: string;
  label: string;
  checked: boolean;
  onChange: () => void;
}) {
  const compact = useContext(CompactContext);
  return (
    <label
      className={`flex items-center gap-2 rounded-lg border border-vexo-border hover:bg-vexo-surface2 ${compact ? "px-2.5 py-1.5 text-xs" : "px-3 py-2 text-sm"}`}
    >
      <input type="radio" name={name} checked={checked} onChange={onChange} className="shrink-0" />
      {label}
    </label>
  );
}

function YesNo({
  value,
  onChange,
  name,
}: {
  value: boolean | null;
  onChange: (v: boolean) => void;
  name: string;
}) {
  return (
    <div className="flex gap-2">
      <RadioOption name={name} label="Sim" checked={value === true} onChange={() => onChange(true)} />
      <RadioOption name={name} label="Não" checked={value === false} onChange={() => onChange(false)} />
    </div>
  );
}
