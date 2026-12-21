import { createHash } from "node:crypto";
import { AsyncLocalStorage } from "node:async_hooks";
import { clearTimeout, setTimeout } from "node:timers";
import {join} from "node:path";
import {savePrivateDomFailure} from "./local-browser/private-dom-failure.mjs";
import type { OfficialJsonRenderedRawRow, OfficialJsonRenderedPageCapture, OfficialJsonRenderedReplay } from "./officialJsonRenderedTraversalValidator";
import { irreversibleOfficialJsonEvidenceId } from "./officialJsonEvidence";
import { hasUniqueJsonObjectKeys } from "./strictJsonObjectKeys";
import { tagBGradeIndependentTraversalFailure } from "./independentTraversalDiagnostics";
import { isWorkdayChallengeHtml, recordWorkdayAccessResponse, waitForWorkdayRequest } from "./workdayRequestPolicy";
import { PFIZER_LIST_ROW_UNKNOWN, pfizerQuarantinedEvidenceKey } from "./pfizerWorkdayTraversal";
const ENTRY = "https://pfizer.wd1.myworkdayjobs.com/en-US/PfizerCareers";
const COUNTRY = "6cb77610a8a543aea2d6bc10457e35d4";
export const PFIZER_DETAIL_UNVERIFIED="PFIZER_DETAIL_UNVERIFIED";
const CHANNEL = "source:source-pfizer-china-social:default";
const object = (v: unknown): Record<string, any> => { if (!v || typeof v !== "object" || Array.isArray(v))
    throw Error("Pfizer UI object is invalid"); return v as Record<string, any>; };
const renderedTitleText = (value:string) => value.replace(/&amp;/gu,"&").replace(/&quot;/gu,'"').replace(/&apos;|&#0*39;/gu,"'").replace(/&lt;/gu,"<").replace(/&gt;/gu,">").replace(/\s+/gu," ").trim();
/** The incomplete slot must be visible in the independent list itself. Never reconstruct a URL or title. */
export function pfizerDomListSlots(listPage: Record<string, any>): Array<{officialId: string; card?: {href: string; title: string}; domRow?: string;unidentified?:true}> {
    const cards = listPage.cards as Array<{href:string;title:string}>;
    const label = /^Page (\d+) of (\d+)$/.exec(String(listPage.pageLabel));
    const total = /^(\d+) JOBS FOUND$/.exec(String(listPage.totalText));
    if (!label || !total || !Array.isArray(cards)) throw Error("Pfizer DOM slot declaration is invalid");
    const expected = Math.min(20, Number(total[1]) - (Number(label[1]) - 1) * 20);
    if(Array.isArray(listPage.physicalRows)){
        if(listPage.physicalRows.length!==expected||JSON.stringify(listPage.physicalRows.flatMap((r:any)=>r.cards))!==JSON.stringify(cards))throw Error('Pfizer physical list slots do not reconcile');
        const slots=listPage.physicalRows.map((row:any,index:number)=>{
            if(typeof row.html!=='string'||!Array.isArray(row.cards))throw Error('Pfizer physical list row is invalid');
            const card=row.cards.length===1?row.cards[0]:undefined;let id;
            try{id=card&&/_(\d{7})(?:-\d+)?$/.exec(new URL(card.href).pathname)?.[1];}catch{/* Retain the original unresolved row. */}
            return id?{officialId:id,card}:{officialId:`unidentified:${createHash('sha256').update(JSON.stringify([listPage.pageLabel,index,row])).digest('hex')}`,domRow:JSON.stringify(row),unidentified:true as const};
        });
        if(new Set(slots.map((s:any)=>s.officialId)).size!==slots.length)throw Error('Pfizer DOM duplicate ID');
        return slots;
    }
    const complete = cards.map(card => ({officialId: /_(\d{7})(?:-\d+)?$/.exec(new URL(card.href).pathname)?.[1] ?? "", card}));
    if (complete.some(row => !row.officialId) || new Set(complete.map(row => row.officialId)).size !== complete.length)
        throw Error("Pfizer DOM duplicate or invalid ID");
    if (cards.length === expected) return complete;
    if (cards.length > expected || typeof listPage.domSnapshot !== "string") throw Error("Pfizer DOM unexplained missing slot");
    const section = /- list "Page \d+ of \d+":\n([\s\S]*?)(?=\n\s*- navigation "pagination":)/.exec(listPage.domSnapshot)?.[1];
    if (!section) throw Error("Pfizer DOM list evidence is missing");
    const slots: Array<{officialId: string; card?: {href:string;title:string}; domRow?:string}> = [];
    let previousEnd = 0;
    for (const match of section.matchAll(/^[ \t]*- listitem: "(\d{7})"$/gm)) {
        const officialId = match[1]!, end = match.index! + match[0].length;
        const card = complete.find(row => row.officialId === officialId)?.card;
        const domRow = section.slice(previousEnd, end).trim(); previousEnd = end;
        if (!card && !new RegExp(`^- list:\n[ \t]+- listitem: "${officialId}"$`).test(domRow))
            throw Error("Pfizer DOM unreviewed missing slot");
        slots.push(card ? {officialId,card} : {officialId,domRow});
    }
    if (slots.length !== expected || new Set(slots.map(row => row.officialId)).size !== expected ||
        slots.filter(row => row.card).length !== cards.length || slots.filter(row => row.card).some((row, index) => row.card !== cards[index]))
        throw Error("Pfizer DOM slot set does not reconcile");
    return slots;
}
/** Publication comparison only: preserve the independent observations and quarantine exact main-side IDs. */
export function pfizerComparisonTraversal(replay: OfficialJsonRenderedReplay, pages: readonly OfficialJsonRenderedPageCapture[], unknownIds: readonly string[]): OfficialJsonRenderedReplay {
    if (unknownIds.length === 0) return replay;
    const unknown = new Set(unknownIds), mapped = new Map<string,string>();
    for (const row of pages.flatMap(page => page.rawRows)) {
        const id = row.rawPayload.officialId as string;
        if (unknown.has(id)) mapped.set(row.sourceJobId, pfizerQuarantinedEvidenceKey(id));
    }
    if (unknown.size !== unknownIds.length || mapped.size !== unknown.size) throw Error("Pfizer main unknown IDs do not match the independent raw identities");
    const excluded = [...new Set([...replay.excludedSourceJobIds.map(key => mapped.get(key) ?? key), ...mapped.values()])].sort();
    return {...replay, matchKeys:replay.matchKeys.filter(key => !mapped.has(key)),
        rawSourceJobIds:replay.rawSourceJobIds.map(key => mapped.get(key) ?? key).sort(),
        excludedSourceJobIds:excluded, excludedCount:excluded.length};
}
/** Independent path classifies native HTML JSON-LD plus rendered locations, never main API country fields. */
export function replayPfizerRenderedRow(row: OfficialJsonRenderedRawRow, index: number): OfficialJsonRenderedRawRow["scopeDecision"] {
    const raw = object(row.rawPayload);
    if (typeof raw.capturedAt !== "string" || !Number.isFinite(Date.parse(raw.capturedAt)) || new Date(raw.capturedAt).toISOString() !== raw.capturedAt) throw Error("Pfizer UI capturedAt is invalid");
    if(raw.quarantineCode==='PFIZER_LIST_IDENTITY_UNRESOLVED'){
      const slot=pfizerDomListSlots(object(raw.domPage))[index];
      if(!slot?.unidentified||raw.officialId!==slot.officialId||raw.domRow!==slot.domRow||row.recordIndex!==index||raw.noOmissionVerified!==false||
        row.sourceJobId!==pfizerQuarantinedEvidenceKey(slot.officialId)||row.rawEvidenceId!==irreversibleOfficialJsonEvidenceId(slot.officialId)||row.scopeMarker!=='UNKNOWN_IDENTITY'||row.scopeDecision!=='EXCLUDED_AUDITED')throw Error('Pfizer unresolved physical row binding invalid');
      return 'EXCLUDED_AUDITED';
    }
    if(raw.quarantineCode===PFIZER_DETAIL_UNVERIFIED){
      if(typeof raw.officialId!=="string"||!/^\d{7}$/u.test(raw.officialId)||row.recordIndex!==index||
        row.sourceJobId!==pfizerQuarantinedEvidenceKey(raw.officialId)||row.rawEvidenceId!==irreversibleOfficialJsonEvidenceId(raw.officialId)||
        row.scopeMarker!=="UNKNOWN"||row.scopeDecision!=="EXCLUDED_AUDITED"||raw.noOmissionVerified!==false||
        !raw.detailFailure||!["NATIVE_DETAIL_UNVERIFIED","ACCESS_RESTRICTED"].includes(raw.detailFailure.code)||
        typeof raw.detailUrl!=="string"||typeof raw.title!=="string")throw Error("Pfizer unverified native detail binding invalid");
      return "EXCLUDED_AUDITED";
    }
    if (raw.quarantineCode !== undefined) {
        if (raw.quarantineCode !== PFIZER_LIST_ROW_UNKNOWN || raw.noOmissionVerified !== false || typeof raw.officialId !== "string" || !/^\d{7}$/u.test(raw.officialId) ||
            row.recordIndex !== index || row.sourceJobId !== pfizerQuarantinedEvidenceKey(raw.officialId) ||
            row.rawEvidenceId !== irreversibleOfficialJsonEvidenceId(raw.officialId) || row.scopeMarker !== "UNKNOWN" ||
            row.scopeDecision !== "EXCLUDED_AUDITED" || typeof raw.domRow !== "string" ||
            !new RegExp(`^- list:\n[ \t]+- listitem: "${raw.officialId}"$`).test(raw.domRow) ||
            Object.keys(raw).some(key => !["officialId","quarantineCode","noOmissionVerified","domRow","capturedAt","listPage","originalCaptureSha256","originalRowSha256"].includes(key)))
            throw Error("Pfizer quarantined DOM row is not the reviewed incomplete slot");
        return "EXCLUDED_AUDITED";
    }
    if (row.recordIndex !== index || typeof raw.officialId !== "string" || !/^\d{7}$/u.test(raw.officialId) || typeof raw.externalPath !== "string" || !/^\/job\/[^?#]+$/u.test(raw.externalPath) ||
        !new RegExp(`_${raw.officialId}(?:-\\d+)?$`, "u").test(raw.externalPath) || typeof raw.title !== "string" || typeof raw.renderedTitle !== "string" || !renderedTitleText(raw.renderedTitle) || raw.renderedId !== raw.officialId || raw.applyEnabled !== true ||
        !Array.isArray(raw.renderedLocations) || raw.renderedLocations.length === 0 || raw.renderedLocations.some((x: unknown) => typeof x !== "string" || !x.trim()) || new Set(raw.renderedLocations).size !== raw.renderedLocations.length)
        throw Error("Pfizer rendered identity or activity mismatch");
    const detailUrl = new URL(raw.detailUrl);
    if (detailUrl.origin !== "https://pfizer.wd1.myworkdayjobs.com" || detailUrl.pathname !== "/en-US/PfizerCareers" + raw.externalPath || detailUrl.search !== `?Location_Country=${COUNTRY}` || detailUrl.hash || detailUrl.username || detailUrl.password)
        throw Error("Pfizer rendered detail URL mismatch");
    if (typeof raw.jsonLd !== "string" || !hasUniqueJsonObjectKeys(raw.jsonLd))
        throw Error("Pfizer rendered JSON-LD is invalid");
    const ld = object(JSON.parse(raw.jsonLd)), address = object(object(ld.jobLocation).address);
    if (ld["@type"] !== "JobPosting" || object(ld.identifier).value !== raw.officialId || typeof ld.title !== "string" || renderedTitleText(ld.title) !== renderedTitleText(raw.renderedTitle))
        throw Error("Pfizer JSON-LD identity mismatch");
    const countries = address.addressCountry;
    if (row.scopeMarker !== countries || row.rawEvidenceId !== irreversibleOfficialJsonEvidenceId(raw.officialId) || row.sourceJobId !== `workday:sha256:${createHash("sha256").update(raw.externalPath).digest("hex")}`)
        throw Error("Pfizer rendered row commitment mismatch");
    const locations: string[] = raw.renderedLocations;
    const decision = pfizerRenderedScopeDecision(countries, address.addressLocality, locations);
    if (row.scopeDecision !== decision)
        throw Error("Pfizer rendered scope decision mismatch");
    return decision;
}

/** Classify a rendered Pfizer detail from its country and all rendered locations.
 * The China and India branches stay as audited; a role whose primary country is foreign but
 * whose (expanded) locations include a mainland-China office is included — same rule as the
 * main API projection (#108). Rendered multi-location details collapse to the first five
 * locations until "View All N Locations" is expanded. */
export function pfizerRenderedScopeDecision(
    country: unknown, addressLocality: unknown, locations: readonly string[]
): OfficialJsonRenderedRawRow["scopeDecision"] {
    if (country === "China" && typeof addressLocality === "string" && /^(?:CHN|China) - /u.test(addressLocality) &&
        locations.some(v => /^(?:China|CHN) - /u.test(v) && !/Hong Kong|Taiwan|Macau|Macao/iu.test(v)))
        return "INCLUDED_MAINLAND";
    if (country === "India" && typeof addressLocality === "string" && /^IND - /u.test(addressLocality) && /^India - /u.test(locations[0]!) &&
        locations.every(v => /^India - [A-Za-z ]+$/u.test(v) || ["APAC - Any Pfizer Site", "Europe - Any Pfizer Site", "IDM - Any Pfizer Site"].includes(v)))
        return "EXCLUDED_AUDITED";
    if (locations.some(v => /^(?:China|CHN) - /u.test(v) && !/Hong Kong|Taiwan|Macau|Macao/iu.test(v)))
        return "INCLUDED_MAINLAND";
    throw Error("Pfizer rendered country is unknown or conflicting");
}

export function assertPfizerRenderedPage(page: OfficialJsonRenderedPageCapture): void {
    const scope = object(page.rawRows[0]?.rawPayload.listPage);
    const expectedUrl = ENTRY + `?Location_Country=${COUNTRY}`;
    const expectedRange = `${(page.pageNumber - 1) * 20 + 1} - ${Math.min(page.pageNumber * 20, page.declaredTotalJobs)} of ${page.declaredTotalJobs} jobs`;
    if (scope.url !== expectedUrl || scope.title !== "Search for Jobs" || scope.countryFilter !== "China clear filter" ||
        scope.filterCount !== 1 || scope.searchText !== "" || scope.pageLabel !== `Page ${page.pageNumber} of ${page.declaredTotalPages}` ||
        typeof scope.range !== "string" || scope.range.trim() !== expectedRange || scope.totalText !== `${page.declaredTotalJobs} JOBS FOUND` || scope.nextControlPresent !== page.nextControlPresent ||
        typeof scope.capturedAt !== "string" || !Number.isFinite(Date.parse(scope.capturedAt))) throw Error("Pfizer archived rendered page scope mismatch");
    if(scope.physicalRows!==undefined){
      const slots=pfizerDomListSlots(scope);
      if(slots.length!==page.rawRows.length||slots.some((slot,index)=>page.rawRows[index]!.rawEvidenceId!==irreversibleOfficialJsonEvidenceId(slot.officialId)||
        slot.unidentified&&JSON.stringify(page.rawRows[index]!.rawPayload.domPage)!==JSON.stringify(scope)))throw Error('Pfizer physical page binding mismatch');
    }
}

export async function capturePfizerRenderedTraversal(page: import("playwright-core").Page, signal?: AbortSignal, options: {failureDirectory?: string} = {}): Promise<OfficialJsonRenderedPageCapture[]> {
    const entry = ENTRY + `?Location_Country=${COUNTRY}`;
    let sourceFetchStage="PFIZER_ENTRY_NAVIGATION",navigation: import("playwright-core").Response | null | undefined;
    let detail: import("playwright-core").Page | undefined;
    const pages: OfficialJsonRenderedPageCapture[] = [];
    let total: number | undefined, totalPages: number | undefined, currentPage: number | undefined, currentRecord: number | undefined;
    let currentCard: {href:string;title:string} | undefined, detailNavigationStatus: number | undefined;
    const seen = new Set<string>();
    let listAccessDenied = false, accessHttpStatus: number | undefined, retryAfter: string | undefined;
    const access = new AbortController();
    const accessSignal = access.signal;
    const accessRecordings: Promise<void>[] = [];
    const observeAccess = AsyncLocalStorage.bind((response: import("playwright-core").Response) => {
      const status = response.status();
      if (status !== 403 && status !== 429) return;
      const url = new URL(response.url()), type = response.request().resourceType();
      if (url.origin !== new URL(ENTRY).origin || !["document", "xhr", "fetch"].includes(type) ||
          !/^\/(?:en-US\/PfizerCareers|wday\/cxs\/pfizer\/PfizerCareers)(?:\/|$)/u.test(url.pathname)) return;
      const listResponse = !url.pathname.includes("/job/");
      listAccessDenied ||= listResponse;
      const headers = new Headers(response.headers());
      if (!accessSignal.aborted || listResponse) {
        accessHttpStatus = status;
        retryAfter = headers.get("retry-after") ?? undefined;
      }
      if (type === "document" && listResponse && sourceFetchStage === "PFIZER_ENTRY_NAVIGATION") navigation = response;
      if (type === "document" && !listResponse && sourceFetchStage === "PFIZER_DETAIL_READ") detailNavigationStatus = status;
      if (!accessSignal.aborted) {
        const surface = listResponse ? "list" : "detail";
        access.abort(tagBGradeIndependentTraversalFailure(
          new Error(`Pfizer official ${surface} access restricted (HTTP ${status})`), "B_GRADE_OFFICIAL_ACCESS_RESTRICTED"));
      }
      const recording = recordBrowserAccessResponse(response, headers);
      accessRecordings.push(recording);
      void recording.catch(() => undefined);
    });
    const untilAccessDenied = async <T>(run: () => Promise<T>): Promise<T> => {
      accessSignal.throwIfAborted();
      let interrupt: () => void;
      const denied = new Promise<never>((_, reject) => {
        interrupt = () => reject(accessSignal.reason);
        accessSignal.addEventListener("abort", interrupt, { once: true });
      });
      try { return await Promise.race([run(), denied]); }
      finally { accessSignal.removeEventListener("abort", interrupt!); }
    };
    page.context().on('response',observeAccess);
    try {
    const cards = page.locator('[data-automation-id="jobTitle"]');
    await waitForWorkdayRequest(entry, signal);
    navigation = await untilAccessDenied(() => page.goto(entry, { waitUntil: "domcontentloaded", timeout: 60000 }));
    if (!navigation || navigation.status() !== 200 || page.url() !== entry)
        throw Error("Pfizer UI entry navigation failed");
    sourceFetchStage="PFIZER_COUNTRY_READY";
    await untilAccessDenied(() => page.getByRole("button", { name: "China clear filter", exact: true }).waitFor({ state: "visible", timeout: 30000 }));
    const lists:Array<{slots:ReturnType<typeof pfizerDomListSlots>;listPage:Record<string,unknown>;pageNumber:number;total:number;totalPages:number;nextPresent:boolean}>=[];
        for (let index = 1; index <= 20; index++) {
            currentPage=index;currentRecord=undefined;currentCard=undefined;sourceFetchStage="PFIZER_LIST_READ";
            signal?.throwIfAborted();
            await untilAccessDenied(() => page.locator('[data-automation-id="jobFoundText"]').filter({ hasText: /^\d+ JOBS FOUND$/u }).waitFor({ state: "visible", timeout: 60000 }));
            const label = await page.locator('ul[aria-label^="Page "]').getAttribute("aria-label");
            const match = /^Page (\d+) of (\d+)$/u.exec(label ?? "");
            const count = Number((await page.locator('[data-automation-id="jobFoundText"]').innerText()).match(/^\d+/u)?.[0]);
            if (!match || Number(match[1]) !== index || !Number.isSafeInteger(count) || count < 1)
                throw Error("Pfizer UI page declaration failed");
            total ??= count;
            totalPages ??= Number(match[2]);
            if (count !== total || Number(match[2]) !== totalPages || totalPages !== Math.ceil(total / 20))
                throw Error("Pfizer UI declared total changed");
            const range = await page.locator('[data-automation-id="jobOutOfText"]').innerText();
            if (range !== `${(index - 1) * 20 + 1} - ${Math.min(index * 20, total)} of ${total} jobs`)
                throw Error("Pfizer UI range is not settled");
            const links = await cards.evaluateAll(es => es.map(e => ({ href: (e as HTMLAnchorElement).href, title: e.textContent?.trim() ?? "" })));
            const needsPhysical=links.length!==Math.min(20,total-(index-1)*20)||links.some(card=>{try{return !/_\d{7}(?:-\d+)?$/.test(new URL(card.href).pathname);}catch{return true;}});
            const physicalRows=needsPhysical?await page.locator('ul[aria-label^="Page "]').evaluateAll(lists=>Array.from(lists[0]?.querySelectorAll(':scope > li')??[]).map(row=>({html:row.outerHTML,cards:Array.from(row.querySelectorAll('[data-automation-id="jobTitle"]')).map(e=>({href:(e as HTMLAnchorElement).href,title:e.textContent?.trim()??''}))}))):undefined;
            const physical=physicalRows?.length===Math.min(20,total-(index-1)*20)?{physicalRows,cards:links}:{};
            const slots = pfizerDomListSlots({cards:links,pageLabel:label,totalText:`${total} JOBS FOUND`,...physical,
                ...(links.length === Math.min(20,total-(index-1)*20) ? {} : {domSnapshot:await page.locator("body").ariaSnapshot()})});
            for(const slot of slots){if(seen.has(slot.officialId))throw Error("Pfizer UI duplicate official ID");seen.add(slot.officialId);}
            sourceFetchStage="PFIZER_LIST_READ";
            const next = page.getByRole("button", { name: "next", exact: true });
            const nextPresent = await next.count() === 1 && await next.isVisible() && await next.isEnabled();
            if (nextPresent !== (index < totalPages))
                throw Error("Pfizer UI terminal control contradicts page declaration");
            const listPage = { url: page.url(), title: await page.title(), countryFilter: "China clear filter", filterCount: 1,
                searchText: await page.getByRole("textbox").inputValue(), pageLabel: label, range, totalText: `${total} JOBS FOUND`,
                nextControlPresent: nextPresent, capturedAt: new Date().toISOString(),...physical };
            await untilAccessDenied(async () => {
                await page.getByRole("button", {name:"China clear filter",exact:true}).waitFor({state:"visible"});
                await page.getByRole("button", {name:"Clear All (1)",exact:true}).waitFor({state:"visible"});
            });
            lists.push({slots,listPage,pageNumber:index,total,totalPages,nextPresent});
            if (!nextPresent) {
                if (seen.size !== total)
                    throw Error("Pfizer UI final raw set mismatch");
                break;
            }
            sourceFetchStage="PFIZER_PAGE_ADVANCE";
            await waitForWorkdayRequest(entry, signal);
            await untilAccessDenied(() => next.click());
            await untilAccessDenied(() => page.locator(`ul[aria-label="Page ${index + 1} of ${totalPages}"]`).waitFor({ state: "attached", timeout: 60000 }));
        }
        if(!total||lists.length!==totalPages||seen.size!==total||lists.at(-1)?.nextPresent)throw Error("Pfizer UI safety limit reached without complete list evidence");
        accessSignal.throwIfAborted();
    for(const list of lists){
      currentPage=list.pageNumber;const rawRows:OfficialJsonRenderedRawRow[]=[];
      for(const [recordIndex,slot] of list.slots.entries()){
        currentRecord=recordIndex;currentCard=slot.card;sourceFetchStage="PFIZER_DETAIL_READ";signal?.throwIfAborted();
        if(!slot.card){rawRows.push({sourceJobId:pfizerQuarantinedEvidenceKey(slot.officialId),rawEvidenceId:irreversibleOfficialJsonEvidenceId(slot.officialId),scopeMarker:slot.unidentified?'UNKNOWN_IDENTITY':"UNKNOWN",scopeDecision:"EXCLUDED_AUDITED",recordIndex,
          rawPayload:{officialId:slot.officialId,quarantineCode:slot.unidentified?'PFIZER_LIST_IDENTITY_UNRESOLVED':PFIZER_LIST_ROW_UNKNOWN,noOmissionVerified:false,domRow:slot.domRow,...(slot.unidentified?{domPage:list.listPage}:{}),capturedAt:new Date().toISOString()}});continue;}
        const link=slot.card,path=new URL(link.href).pathname.slice("/en-US/PfizerCareers".length),id=slot.officialId;
        detailNavigationStatus=undefined;
        try{
          accessSignal.throwIfAborted();
          const target=new URL(link.href);if(target.origin!==new URL(ENTRY).origin||target.pathname!=="/en-US/PfizerCareers"+path||!/^\/job\/[^?#]+$/u.test(path)||!new RegExp(`_${id}(?:-\\d+)?$`,"u").test(path)||target.search!==`?Location_Country=${COUNTRY}`||target.hash||target.username||target.password)throw Error("Pfizer detail link is outside the official native chain");
          await waitForWorkdayRequest(link.href, signal);
          detail??=await page.context().newPage();
                const response = await untilAccessDenied(() => detail!.goto(link.href, { waitUntil: "domcontentloaded", timeout: 60000 }));
                detailNavigationStatus=response?.status();
                if (!response || response.status() !== 200 || detail!.url() !== link.href)
                    throw Error("Pfizer UI native detail navigation failed");
                await untilAccessDenied(async () => {
                    await detail!.locator('[data-automation-id="jobPostingHeader"]').waitFor({ state: "visible", timeout: 60000 });
                    await detail!.getByRole("button", { name: "Apply", exact: true }).waitFor({ state: "visible", timeout: 30000 });
                });
                // Multi-location details collapse to five locations behind a "View All N
                // Locations" control. Expand it so a mainland location beyond the first five
                // (e.g. a global role posted from Poland with China - Shanghai among 27
                // locations) is visible to the independent scope classifier.
                const collapsedLocations = detail!.locator('[data-automation-id="locationButton-collapsed"]');
                if (await collapsedLocations.count() === 1) {
                    await untilAccessDenied(async () => {
                        await collapsedLocations.scrollIntoViewIfNeeded().catch(() => undefined);
                        await collapsedLocations.click();
                    });
                    await detail!.waitForFunction(() => {
                        const extra = document.querySelectorAll('[data-automation-id="job-posting-details"] [data-automation-id="additionalLocations"] dd');
                        return extra.length > 0 || !document.querySelector('[data-automation-id="locationButton-collapsed"]');
                    }, undefined, { timeout: 15000 }).catch(() => undefined);
                }
                // The first five locations stay in the main "locations" list; "View All N
                // Locations" renders the remaining entries in [data-automation-id=additionalLocations].
                const renderedLocations = [
                    ...await detail!.locator('[data-automation-id="job-posting-details"] [data-automation-id="locations"] dd').allTextContents(),
                    ...await detail!.locator('[data-automation-id="job-posting-details"] [data-automation-id="additionalLocations"] dd').allTextContents()
                ].map(v => v.trim());
                const jsons = await detail!.locator('script[type="application/ld+json"]').allTextContents();
                if (jsons.length !== 1)
                    throw Error("Pfizer native detail has ambiguous JSON-LD");
                const ld = object(JSON.parse(jsons[0]!));
                const rawPayload = { capturedAt: new Date().toISOString(), officialId: id, externalPath: path, title: link.title, detailUrl: link.href,
                    renderedTitle: (await detail!.locator('[data-automation-id="jobPostingHeader"]').innerText()).trim(),
                    renderedId: (await detail!.locator('[data-automation-id="job-posting-details"] [data-automation-id="requisitionId"] dd').innerText()).trim(),
                    renderedLocations,
                    applyEnabled: await detail!.getByRole("button", { name: "Apply", exact: true }).isEnabled(), jsonLd: JSON.stringify({"@type":ld["@type"],identifier:ld.identifier,title:ld.title,jobLocation:ld.jobLocation,datePosted:ld.datePosted}), jsonLdRepresentation: "SCOPE_FIELDS", documentTitle: await detail!.title() };
                const marker = object(object(ld.jobLocation).address).addressCountry;
                const row: OfficialJsonRenderedRawRow = { sourceJobId: `workday:sha256:${createHash("sha256").update(path).digest("hex")}`, rawEvidenceId: irreversibleOfficialJsonEvidenceId(id), scopeMarker: String(marker), scopeDecision: pfizerRenderedScopeDecision(marker, object(object(ld.jobLocation).address).addressLocality, renderedLocations), recordIndex, rawPayload };
                replayPfizerRenderedRow(row, recordIndex);
                accessSignal.throwIfAborted();
                rawRows.push(row);

        }catch(error){
          signal?.throwIfAborted();
          if(listAccessDenied)accessSignal.throwIfAborted();
          let privateCapture:{file:string;sha256:string}|undefined;
          if(detail){try{privateCapture=await savePrivateDomFailure({directory:options.failureDirectory??join(process.env.JOBFINDER_STATE_ROOT??"/data/job-finder","diagnostics","pfizer"),filePrefix:"pfizer-detail",
            context:{kind:"PFIZER_UNVERIFIED_DETAIL_NOT_HTTP_SUCCESS",officialId:id,expectedUrl:link.href,navigationStatus:detailNavigationStatus},
            observe:()=>detail!.evaluate(()=>({url:location.href,title:document.title,readyState:document.readyState,html:document.documentElement.outerHTML}))});}catch{/* Missing diagnostics never turn an unknown job into a closed job. */}
            await detail.close();detail=undefined;
          }
          rawRows.push({sourceJobId:pfizerQuarantinedEvidenceKey(id),rawEvidenceId:irreversibleOfficialJsonEvidenceId(id),scopeMarker:"UNKNOWN",scopeDecision:"EXCLUDED_AUDITED",recordIndex,
            rawPayload:{officialId:id,title:link.title,detailUrl:link.href,quarantineCode:PFIZER_DETAIL_UNVERIFIED,noOmissionVerified:false,capturedAt:new Date().toISOString(),
              detailFailure:{code:accessSignal.aborted?"ACCESS_RESTRICTED":"NATIVE_DETAIL_UNVERIFIED",...(detailNavigationStatus===undefined?{}:{httpStatus:detailNavigationStatus}),...(accessHttpStatus===undefined?{}:{accessHttpStatus}),...(retryAfter===undefined?{}:{retryAfter}),...(privateCapture?{privateCapture}:{})}}});
        }
      }
      rawRows[0]!.rawPayload.listPage=list.listPage;
      pages.push({channelId:CHANNEL,pageNumber:list.pageNumber,declaredTotalPages:list.totalPages,declaredTotalJobs:list.total,uiRequestCandidateIds:[],rawRows,nextControlPresent:list.nextPresent});
    }
    if(listAccessDenied)accessSignal.throwIfAborted();
    await Promise.all(accessRecordings);
    return pages;
    }
    catch(error) {
      const cause=(error instanceof Error?error:Error("Pfizer traversal failed")) as Error & {
        sourceFetchStage:string;privateCapture?:{file:string;sha256:string};privateCaptureUnavailable?:boolean};
      cause.sourceFetchStage=sourceFetchStage;
      try {cause.privateCapture=await savePrivateDomFailure({
        directory:options.failureDirectory ?? join(process.env.JOBFINDER_STATE_ROOT ?? "/data/job-finder","diagnostics","pfizer"),filePrefix:"pfizer-traversal",
        context:{kind:"PFIZER_FAILED_TRAVERSAL_DIAGNOSTIC_NOT_PUBLICATION_EVIDENCE",sourceFetchStage,expectedUrl:entry,
          currentPage,currentRecord,currentCard,completedPages:pages.length,seenIds:seen.size,total,totalPages,
          navigationStatus:navigation?.status(),navigationUrl:navigation?.url(),detailNavigationStatus,accessHttpStatus,retryAfter,
          error:{name:cause.name,message:cause.message,stack:cause.stack}},
        observe:async()=>{
          const snapshot=(target:import("playwright-core").Page)=>target.evaluate(()=>({url:location.href,title:document.title,
            readyState:document.readyState,html:document.documentElement.outerHTML}));
          const results=await Promise.allSettled([snapshot(page),detail?snapshot(detail):Promise.resolve({notCreated:true})]);
          return {list:results[0]!.status==="fulfilled"?results[0]!.value:{captureUnavailable:true},
            detail:results[1]!.status==="fulfilled"?results[1]!.value:{captureUnavailable:true}};
        }});}
      catch {cause.privateCaptureUnavailable=true;}
      throw cause;
    }
    finally {
        page.context().off('response',observeAccess);
        await Promise.allSettled(accessRecordings);
        await detail?.close().catch(() => undefined);
    }
}

async function recordBrowserAccessResponse(response: import("playwright-core").Response, headers: Headers): Promise<void> {
    let challenge = false;
    if (headers.get("cf-mitigated") !== "challenge" && /^text\/html(?:;|$)/iu.test(headers.get("content-type") ?? "")) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            const timeout = new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 1_000); });
            const decoded = await Promise.race([response.body(), timeout]);
            if (decoded) challenge = isWorkdayChallengeHtml(decoded.subarray(0, 64 * 1024).toString("utf8"));
        } catch {
            // The observed status and response headers remain available.
        } finally {
            clearTimeout(timer);
        }
    }
    recordWorkdayAccessResponse(response.url(), response.status(), headers, challenge);
}

/** Wrap actual managed-browser DOM packets in the existing B page model; no main-crawl input is accepted. */
export function pfizerDomPacketsToPages(packets: unknown, originalCaptureSha256: string): OfficialJsonRenderedPageCapture[] {
    if (!/^[a-f0-9]{64}$/u.test(originalCaptureSha256)) throw Error("Pfizer original capture hash is invalid");
    if (!Array.isArray(packets) || packets.length < 1 || packets.length > 20) throw Error("Pfizer DOM packet count is invalid");
    return packets.map(packetValue => {
        const packet = object(packetValue), listPage = object(packet.listPage);
        const label = /^Page (\d+) of (\d+)$/u.exec(String(listPage.pageLabel));
        const total = /^(\d+) JOBS FOUND$/u.exec(String(listPage.totalText));
        if (!label || !total || !Array.isArray(packet.rows) || packet.rows.length < 1) throw Error("Pfizer DOM packet declaration is invalid");
        if (packet.rows.some((row: any) => row?.quarantineCode !== undefined)) {
            const slots = pfizerDomListSlots(listPage);
            if (slots.length !== packet.rows.length || slots.some((slot, index) => {
                const row = object(packet.rows[index]);
                return row.officialId !== slot.officialId || (slot.card
                    ? (row.quarantineCode !== undefined && row.quarantineCode !== PFIZER_DETAIL_UNVERIFIED) || row.title !== slot.card.title || row.detailUrl !== slot.card.href
                    : row.quarantineCode !== (slot.unidentified ? 'PFIZER_LIST_IDENTITY_UNRESOLVED' : PFIZER_LIST_ROW_UNKNOWN) || row.domRow !== slot.domRow);
            })) throw Error("Pfizer quarantined DOM packet disagrees with the original list");
        }
        const rawRows = packet.rows.map((value: unknown, recordIndex: number): OfficialJsonRenderedRawRow => {
            const raw = object(value), quarantined = raw.quarantineCode !== undefined;
            const country = raw.quarantineCode==='PFIZER_LIST_IDENTITY_UNRESOLVED' ? 'UNKNOWN_IDENTITY' : quarantined ? "UNKNOWN" : object(object(object(JSON.parse(String(raw.jsonLd))).jobLocation).address).addressCountry;
            const row: OfficialJsonRenderedRawRow = {
                sourceJobId: quarantined ? pfizerQuarantinedEvidenceKey(raw.officialId) : `workday:sha256:${createHash("sha256").update(String(raw.externalPath)).digest("hex")}`,
                rawEvidenceId: irreversibleOfficialJsonEvidenceId(raw.officialId), scopeMarker: String(country),
                scopeDecision: country === "China" ? "INCLUDED_MAINLAND" : "EXCLUDED_AUDITED", recordIndex,
                rawPayload: {...raw, ...(raw.quarantineCode==='PFIZER_LIST_IDENTITY_UNRESOLVED'?{domPage:listPage}:{}), ...(recordIndex === 0 ? {listPage} : {})}
            };
            replayPfizerRenderedRow(row, recordIndex);
            return row;
        });
        const page = {channelId: CHANNEL, pageNumber: Number(label[1]), declaredTotalPages: Number(label[2]),
            declaredTotalJobs: Number(total[1]), uiRequestCandidateIds: [], rawRows, nextControlPresent: listPage.nextControlPresent};
        assertPfizerRenderedPage(page);
        // Match the native capture's SCOPE_FIELDS carrier. Validate originals
        // before projection; the complete DOM/JSON-LD stays in the hash-bound
        // private capture, while every field used by B replay remains here.
        const scopeFields = ["capturedAt", "officialId", "externalPath", "title", "detailUrl", "renderedTitle", "renderedId", "renderedLocations", "applyEnabled", "documentTitle"];
        const pageFields = ["url", "title", "countryFilter", "filterCount", "searchText", "pageLabel", "range", "totalText", "nextControlPresent", "capturedAt"];
        const scopePage = Object.fromEntries(pageFields.map(key => [key, listPage[key]]));
        page.rawRows = rawRows.map((row, recordIndex) => {
            const raw = object(packet.rows[recordIndex]), quarantined = raw.quarantineCode !== undefined;
            const ld = quarantined ? undefined : object(JSON.parse(raw.jsonLd));
            const rawPayload = {
                ...(quarantined ? {officialId:raw.officialId,quarantineCode:raw.quarantineCode,noOmissionVerified:false,...(raw.quarantineCode===PFIZER_DETAIL_UNVERIFIED?{title:raw.title,detailUrl:raw.detailUrl,detailFailure:raw.detailFailure}:{domRow:raw.domRow,...(raw.quarantineCode==='PFIZER_LIST_IDENTITY_UNRESOLVED'?{domPage:listPage}:{})}),capturedAt:raw.capturedAt} : {
                    ...Object.fromEntries(scopeFields.filter(key => raw[key] !== undefined).map(key => [key, raw[key]])),
                    jsonLd: JSON.stringify({"@type": ld!["@type"], identifier: ld!.identifier, title: ld!.title, jobLocation: ld!.jobLocation, datePosted: ld!.datePosted}),
                    jsonLdRepresentation: "SCOPE_FIELDS"}), originalCaptureSha256,
                originalRowSha256: createHash("sha256").update(JSON.stringify(raw)).digest("hex"),
                ...(recordIndex === 0 ? {listPage: {...scopePage,
                    originalListPageSha256: createHash("sha256").update(JSON.stringify(listPage)).digest("hex")}} : {})
            };
            const projected = {...row, rawPayload};
            replayPfizerRenderedRow(projected, recordIndex);
            return projected;
        });
        assertPfizerRenderedPage(page);
        return page;
    });
}
