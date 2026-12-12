import { useMutation, usePaginatedQuery, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ConvexError } from "convex/values";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useState } from "react";
import { api } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/Button";
import { Dialog } from "@/components/Dialog";
import { ErrorLine, Field, Input, Textarea } from "@/components/Field";
import { List, ListRow } from "@/components/ListRow";
import { Select } from "@/components/Select";
import { StatusTag } from "@/components/StatusTag";
import { Text } from "@/components/Text";
import { toast } from "@/components/Toast";
import { manualReview, type ManualPosting as Manual } from "./postingReview";
import { pursuitsHref } from "./url";
import type { Pursuit } from "./words";

type Company = FunctionReturnType<typeof api.pursuits.companyChoices>[number];
type Posting = NonNullable<FunctionReturnType<typeof api.pursuits.postingPreview>>;
type Draft = Required<Manual>;
const blank: Draft = { title: "", location: "", url: "", description: "" };

function Companies({ choose }: { choose: (c: Company) => void }) {
  const [search, setSearch] = useState("");
  const companies = useQuery(api.pursuits.companyChoices, { search: search.trim() });
  return (
    <>
      <Field label="Company">{(props) => <Input {...props} icon="search" placeholder="Search your companies" value={search} onChange={(e) => setSearch(e.target.value)} />}</Field>
      {!companies ? <Text muted>Looking for companies…</Text> : companies.length ? (
        <List label="Your companies">
          {companies.map((c) => <ListRow key={c.id} title={c.name} line={c.domain} onOpen={() => choose(c)} />)}
        </List>
      ) : <Text size="sm">No match. Add or restore the employer in <Link href="/companies" className="underline">Companies</Link> first.</Text>}
    </>
  );
}

function Choices({ p, choose }: { p: Pursuit; choose: (id: Id<"postings">) => void }) {
  const { results, status, loadMore } = usePaginatedQuery(api.pursuits.postingChoices, { id: p.id }, { initialNumItems: 20 });
  return (
    <>
      <Text size="label">Saved roles at {p.company}</Text>
      {status === "LoadingFirstPage" ? <Text muted>Loading…</Text> : !results.length ? <Text size="sm" muted>No saved roles yet. Paste a posting to add one.</Text> : (
        <List label="Saved roles">
          {results.map((r) => (
            <ListRow key={r.postingId} wrap title={r.title}
              line={[r.location || "Location not listed", r.closed ? "No longer listed" : r.manual ? "Added by hand" : null, !r.hasDescription && "No description"].filter(Boolean).join(" · ")}
              tag={r.pursuitId && <StatusTag tone="info">{r.pursuitId === p.id ? "Current" : "Already linked"}</StatusTag>}
              onOpen={() => choose(r.postingId)} />
          ))}
        </List>
      )}
      {(status === "CanLoadMore" || status === "LoadingMore") && <Button detail="Show the next 20 saved roles at this company." note="Free" loading={status === "LoadingMore"} loadingLabel="Loading" onClick={() => loadMore(20)}>More roles</Button>}
    </>
  );
}

function Fields({ draft, set }: { draft: Draft; set: (next: Draft) => void }) {
  return (
    <>
      <Field label="Job title">{(props) => <Input {...props} value={draft.title} onChange={(e) => set({ ...draft, title: e.target.value })} />}</Field>
      <Field label="Location">{(props) => <Input {...props} placeholder="City, remote area or work site, if given" value={draft.location} onChange={(e) => set({ ...draft, location: e.target.value })} />}</Field>
      <Field label="Posting link" hint="The link is saved, not read. Paste the job description for interview prep.">
        {(props) => <Input {...props} inputMode="url" placeholder="https://" value={draft.url} onChange={(e) => set({ ...draft, url: e.target.value })} />}
      </Field>
      <Field label="Job description" hint="Include a description, a link or both." error={draft.description.trim().length > 40000 ? "Shorten the description to 40,000 characters." : undefined}>
        {(props) => <Textarea {...props} rows={5} grow={false} value={draft.description} onChange={(e) => set({ ...draft, description: e.target.value })} />}
      </Field>
    </>
  );
}

// On a step change, start at the top even after reading a long posting or list.
function focusStep(step: HTMLDivElement | null) {
  if (step) {
    step.focus({ preventScroll: true });
    step.parentElement?.scrollTo(0, 0);
  }
}

// No write until the person reviews a specific posting. Keep the original pursuit and
// posting ids across live updates; the mutation also checks the preview version.
export function PostingDialog({ pursuit, employer, small, close }: { pursuit?: Pursuit; employer?: Company; small: boolean; close: () => void }) {
  const [p] = useState(pursuit);
  const [company, setCompany] = useState<Company | undefined>(() => p ? { id: p.companyId, name: p.company, domain: null } : employer);
  const [directionId, setDirection] = useState<Id<"items">>();
  const [paste, setPaste] = useState(!p);
  const [draft, setDraft] = useState<Draft>(blank);
  const [manual, setManual] = useState<Manual>();
  const [postingId, setPosting] = useState<Id<"postings">>();
  const [reviewedVersion, setReviewedVersion] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const router = useRouter();
  const params = useSearchParams();
  const overview = useQuery(api.roles.overview, !p ? {} : "skip");
  const directions = overview?.directions ?? [];
  const direction = p?.direction?.name ?? directions.find((d) => d.id === directionId)?.name;
  const saved = useQuery(api.pursuits.postingPreview, p && postingId ? { id: p.id, postingId } : "skip");
  const match = useQuery(api.pursuits.manualDuplicate, company && manual ? { companyId: company.id, manual } : "skip");
  const attach = useMutation(api.pursuits.attachPosting);
  const add = useMutation(api.pursuits.addPosting);
  const reviewing = !!(postingId || manual);
  const duplicate = match && !("error" in match) ? match : null;
  const decision = manual && duplicate && manualReview(manual, duplicate, p);
  const existing = decision === "complete" ? null : duplicate;
  if (saved && !reviewedVersion) setReviewedVersion(saved.version);
  const preview = saved ?? existing ?? manual;
  const elsewhere = saved?.pursuitId && saved.pursuitId !== p?.id;
  const problem = saved === null ? "That role isn’t available. Choose another one."
    : saved && reviewedVersion !== saved.version ? "The posting changed. Go back and review it again."
    : match && "error" in match ? match.error : error;
  const size = small ? "lg" : "md";
  const reset = () => { setManual(undefined); setPosting(undefined); setReviewedVersion(undefined); setError(undefined); };
  const back = () => {
    if (reviewing) reset();
    else if (p) setPaste(false);
    else setCompany(undefined);
  };
  const openRole = (role: Id<"postings">, status: string | null) => {
    close();
    router.replace(pursuitsHref(params, { status, role, pursuit: null, direction: null, tab: "role" }), { scroll: false });
  };
  const confirm = async () => {
    if (!company) return;
    setBusy(true);
    setError(undefined);
    try {
      const id = p
        ? await attach({ id: p.id, expectedPostingId: p.postingId, ...(saved ? { postingId: saved.postingId, version: saved.version } : { manual: manual! }) })
        : (await add({ companyId: company.id, manual: manual!, directionId })).postingId;
      toast({ message: p ? "Role linked" : "Pursuit started", icon: "done" });
      openRole(id, p?.status === "closed" ? "closed" : "pursuing");
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Couldn’t save this role. Try again.");
      setBusy(false);
    }
  };
  let action;
  if (reviewing) {
    const other = existing ?? (elsewhere ? saved : null);
    if (other) action = decision === "reviewExisting"
      ? <Button detail="Check the description before attaching this existing role." note="Free" size={size} variant="primary" onClick={() => { reset(); setPosting(other.postingId); }}>Review saved role</Button>
      : <Button detail="See what you already saved instead of making a duplicate." note="Free" size={size} variant="primary" onClick={() => openRole(other.postingId, other.pursuitId ? null : "all")}>{other.pursuitId ? "Open pursuit" : "Open role"}</Button>;
    else if (preview && !problem && (saved || match !== undefined)) action = (
      <Button size={size} variant="primary" loading={busy} loadingLabel="Saving" detail={p ? "Saves this version on the same pursuit for interview prep." : "Saves the role and starts a pursuit."} note="Free · change the linked role later" onClick={confirm}>
        {p ? "Confirm link" : "Start pursuit"}
      </Button>
    );
  } else if (company && paste) {
    const reason = !draft.title.trim() ? "Enter a job title." : !draft.url.trim() && !draft.description.trim() ? "Paste a description or a link." : draft.description.trim().length > 40000 ? "Shorten the description first." : undefined;
    action = (
      <Button size={size} variant="primary" reason={reason} detail="Check the role and look for duplicates before saving." note="Free · nothing saved yet"
        onClick={() => setManual({
          title: draft.title.trim(), location: draft.location.trim() || undefined,
          url: draft.url.trim() || undefined, description: draft.description.trim() || undefined,
        })}>
        Review
      </Button>
    );
  }
  return (
    <Dialog open wide onOpenChange={(open) => { if (!open && !busy) close(); }} title={reviewing ? "Review role" : !p ? "Add a role" : p.postingId ? "Change linked role" : "Attach a role"}
      footer={<div className="flex items-center justify-end gap-2"><Button size={size} disabled={busy} onClick={close}>Cancel</Button>{action}</div>}>
      <div key={postingId ?? (reviewing ? "review" : !company ? "company" : paste ? "paste" : "choices")} ref={focusStep} tabIndex={-1} className="flex shrink-0 flex-col gap-3 pb-4 wrap-anywhere outline-none">
        {company && (
          <div className="flex flex-wrap items-center gap-2">
            {(reviewing || paste) && <Button variant="ghost" size={size} disabled={busy} onClick={back}>Back</Button>}
            <Text size="sm" className="min-w-0 flex-1">{[company.name, company.domain, direction].filter(Boolean).join(" · ")}</Text>
          </div>
        )}
        {!company ? <Companies choose={setCompany} /> : reviewing ? (
          <>
            {problem && <div role="alert"><ErrorLine>{problem}</ErrorLine></div>}
            {!problem && (manual ? match === undefined : saved === undefined) ? <Text role="status">Checking the role…</Text> : preview && (
              <>
                {existing && <Text>Already saved. {existing.pursuitId ? "Open its pursuit instead." : p ? "Review the saved version instead of adding another copy." : "Open this role to start a pursuit."}</Text>}
                {elsewhere && <Text>This role belongs to another pursuit. Open it to see its direction and history.</Text>}
                {!existing && !elsewhere && <Text size="sm">{!p ? "Start a new pursuit with this posting." : p.postingId ? `Replace the interview copy for “${p.title}”. Your direction, notes, letters and sent materials stay. Tailored resumes stay with their original roles.` : "Keep this pursuit, its direction, contacts and notes. Save this version for interview prep."}</Text>}
                <Preview role={preview} />
              </>
            )}
          </>
        ) : paste ? (
          <>
            {!p && !!directions.length && (
              <div className="flex flex-col gap-1.5">
                <Text size="label">Direction</Text>
                <Select label="Direction" value={directionId ?? "none"} onChange={(id) => setDirection(id === "none" ? undefined : id as Id<"items">)}
                  options={[{ value: "none", label: "No direction" }, ...directions.map((d) => ({ value: d.id, label: d.name }))]} />
              </div>
            )}
            <Fields draft={draft} set={setDraft} />
          </>
        ) : p && (
          <>
            <Button size={size} className="self-start" icon="add" detail="Add text or a link when there’s no readable listing." note="Free · review before linking" onClick={() => setPaste(true)}>Paste a posting</Button>
            {p.savedPosting?.manual && p.savedPosting.url && !p.savedPosting.description && (
              <Button detail="Paste the description for this link and review it before saving." note="Free" size={size} className="self-start" onClick={() => { const current = p.savedPosting!; setDraft({ title: current.title, location: current.location ?? "", url: current.url!, description: "" }); setPaste(true); }}>Add the missing description</Button>
            )}
            <Choices p={p} choose={setPosting} />
          </>
        )}
      </div>
    </Dialog>
  );
}

function Preview({ role }: { role: Posting | Manual }) {
  return (
    <section aria-label="Posting preview" className="flex flex-col gap-2 border-t pt-3">
      <Text className="font-semibold">{role.title}</Text>
      <Text size="sm" muted>{[role.location || "Location not listed", "closed" in role && role.closed && "No longer listed"].filter(Boolean).join(" · ")}</Text>
      {role.url && <Text size="sm">{role.url}</Text>}
      <Text size="sm" className="whitespace-pre-wrap">{role.description || "No description. Interview prep won’t read the link."}</Text>
    </section>
  );
}
