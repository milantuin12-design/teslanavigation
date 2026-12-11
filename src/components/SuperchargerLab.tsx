import { useEffect, useMemo, useState } from "react";
import { useServerFn } from "@tanstack/react-start";
import { listPublicChargerHistory } from "@/lib/admin.functions";
import type { Supercharger } from "@/lib/tesla-types";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { BarChart3, Bookmark, Clock3, Compass, Gauge, History, MapPin, PlugZap, Radar, Search, SlidersHorizontal, Sparkles, Star, Trophy, Truck, Wheelchair, X, Zap } from "lucide-react";

type Props = { open: boolean; onOpenChange: (open: boolean) => void; chargers: Supercharger[] };
type HistoryRow = {id:string;chargerName:string;action:string;changedFields:Record<string,unknown>;createdAt:string};
const statusLabel: Record<string,string> = {
  operational:"In bedrijf",construction:"In aanbouw",permit:"Vergunning",expanding:"Wordt uitgebreid",
  works:"Werkzaamheden",works_closed:"Dicht door werkzaamheden",temp_closed:"Tijdelijk gesloten",
  long_closed:"Langdurig gesloten",permanent_closed:"Permanent gesloten",unknown:"Onbekend",
};
const fmt = (n?:number|null) => typeof n==="number" && Number.isFinite(n) ? n.toLocaleString("nl-NL") : "—";
const keyOf = (c:Supercharger) => c.id || `${c.name}|${c.lat}|${c.lng}`;
const distanceKm = (a:Supercharger,b:Supercharger) => {
  const rad=Math.PI/180, dLat=(b.lat-a.lat)*rad, dLng=(b.lng-a.lng)*rad;
  const h=Math.sin(dLat/2)**2+Math.cos(a.lat*rad)*Math.cos(b.lat*rad)*Math.sin(dLng/2)**2;
  return 6371*2*Math.asin(Math.sqrt(Math.min(1,h)));
};
const readable = (value:unknown) => {
  if (value==null || value==="") return "—";
  if (typeof value==="string" || typeof value==="number" || typeof value==="boolean") return String(value);
  try { return JSON.stringify(value); } catch { return "Gewijzigd"; }
};

export default function SuperchargerLab({open,onOpenChange,chargers}:Props) {
  const [query,setQuery]=useState("");
  const [country,setCountry]=useState("");
  const [status,setStatus]=useState("all");
  const [minPower,setMinPower]=useState("0");
  const [minStalls,setMinStalls]=useState("0");
  const [selectedKey,setSelectedKey]=useState("");
  const [showAll,setShowAll]=useState(false);
  const [visited,setVisited]=useState<string[]>([]);
  const [favorites,setFavorites]=useState<string[]>([]);
  const [history,setHistory]=useState<HistoryRow[]>([]);
  const [historyLoading,setHistoryLoading]=useState(false);
  const [historyError,setHistoryError]=useState("");
  const loadHistory=useServerFn(listPublicChargerHistory);

  useEffect(()=>{
    try {
      const v=JSON.parse(window.localStorage.getItem("teslanavigation-visited-superchargers-v1")||"[]");
      const f=JSON.parse(window.localStorage.getItem("teslanavigation-favorite-superchargers-v1")||"[]");
      if(Array.isArray(v)) setVisited(v.filter((x):x is string=>typeof x==="string"));
      if(Array.isArray(f)) setFavorites(f.filter((x):x is string=>typeof x==="string"));
    } catch { /* lokale lijsten blijven optioneel */ }
  },[]);
  useEffect(()=>{try{window.localStorage.setItem("teslanavigation-visited-superchargers-v1",JSON.stringify(visited));}catch{}},[visited]);
  useEffect(()=>{try{window.localStorage.setItem("teslanavigation-favorite-superchargers-v1",JSON.stringify(favorites));}catch{}},[favorites]);
  useEffect(()=>{
    if(!open) return;
    let active=true;
    setHistoryLoading(true); setHistoryError("");
    void loadHistory({data:{limit:100}}).then(rows=>{if(active)setHistory(rows as HistoryRow[]);})
      .catch(()=>{if(active){setHistory([]);setHistoryError("De wijzigingsgeschiedenis kon niet worden geladen. De overige Ontdek-functies blijven beschikbaar.");}})
      .finally(()=>{if(active)setHistoryLoading(false);});
    return()=>{active=false;};
  },[open,loadHistory]);

  const normalize=(s?:string|null)=>(s??"").normalize("NFKC").trim().toLocaleLowerCase("nl-NL");
  const countries=useMemo(()=>{
    const m=new Map<string,{name:string;total:number;active:number;building:number;closed:number}>();
    for(const c of chargers){
      const name=(c.country||"Land onbekend").trim(), k=normalize(name);
      const row=m.get(k)||{name,total:0,active:0,building:0,closed:0};
      row.total++;
      if(c.status==="operational")row.active++;
      if(["construction","permit","expanding"].includes(c.status||""))row.building++;
      if(["works_closed","temp_closed","long_closed","permanent_closed"].includes(c.status||""))row.closed++;
      m.set(k,row);
    }
    return [...m.values()].sort((a,b)=>b.total-a.total);
  },[chargers]);
  const filtered=useMemo(()=>chargers.filter(c=>{
    const hay=[c.name,c.country,c.city,c.province,c.ownerName].map(normalize).join(" ");
    if(query && !hay.includes(normalize(query)))return false;
    if(country && normalize(c.country)!==normalize(country))return false;
    if(status!=="all" && (c.status||"unknown")!==status)return false;
    if((c.maxSpeedKw||0)<Number(minPower))return false;
    if((c.totalStalls||0)<Number(minStalls))return false;
    return true;
  }).sort((a,b)=>a.name.localeCompare(b.name,"nl")), [chargers,query,country,status,minPower,minStalls]);
  const selected=chargers.find(c=>keyOf(c)===selectedKey);
  const active=chargers.filter(c=>c.status==="operational");
  const biggest=[...active].filter(c=>typeof c.totalStalls==="number").sort((a,b)=>(b.totalStalls||0)-(a.totalStalls||0)).slice(0,5);
  const fastest=[...active].filter(c=>typeof c.maxSpeedKw==="number").sort((a,b)=>(b.maxSpeedKw||0)-(a.maxSpeedKw||0)).slice(0,5);
  const alternatives=selected ? active.filter(c=>keyOf(c)!==keyOf(selected)).map(c=>({charger:c,distance:distanceKm(selected,c)})).sort((a,b)=>a.distance-b.distance).slice(0,5) : [];
  const attention=chargers.filter(c=>["works_closed","temp_closed","long_closed","permanent_closed","unknown"].includes(c.status||"unknown")).sort((a,b)=>a.name.localeCompare(b.name,"nl"));
  const toggle=(list:string[],setter:(v:string[])=>void,id:string)=>setter(list.includes(id)?list.filter(x=>x!==id):[...list,id]);
  const reset=()=>{setQuery("");setCountry("");setStatus("all");setMinPower("0");setMinStalls("0");setShowAll(false);};
  const resultRows=showAll?filtered:filtered.slice(0,40);

  return <Dialog open={open} onOpenChange={onOpenChange}>
    <DialogContent className="max-h-[94vh] w-[min(1120px,97vw)] max-w-none overflow-y-auto border-slate-200 bg-white p-0 text-slate-900">
      <div className="bg-gradient-to-br from-slate-950 via-blue-950 to-slate-900 p-5 text-white sm:p-7">
        <DialogHeader>
          <div className="mb-2 flex items-center gap-2 text-sm font-semibold text-cyan-300"><Sparkles className="h-4 w-4"/> TESLANAVIGATION · ONTDEK</div>
          <DialogTitle className="text-2xl font-black text-white sm:text-3xl">Ontdek het Supercharger-netwerk</DialogTitle>
          <DialogDescription className="max-w-3xl text-slate-300">Doorzoek het netwerk, bekijk echte locatiegegevens, vind alternatieven en houd je eigen bezochte en favoriete locaties bij. Informatie wordt niet aangevuld met verzonnen gegevens.</DialogDescription>
        </DialogHeader>
        <div className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {[["Superchargers",chargers.length],["Operationeel",active.length],["Landen",countries.length],["Sluitingen",attention.length]].map(([label,value])=><div key={label} className="rounded-xl border border-white/10 bg-white/10 p-3"><div className="text-xs text-slate-300">{label}</div><div className="mt-1 text-2xl font-black">{fmt(Number(value))}</div></div>)}
        </div>
      </div>

      <div className="space-y-6 p-4 sm:p-6">
        <section className="rounded-2xl border border-slate-200 p-4">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2"><Search className="h-5 w-5 text-blue-600"/><h3 className="font-bold">Superchargers zoeken</h3><Badge variant="secondary">{filtered.length} resultaten</Badge></div>
            <Button size="sm" variant="outline" onClick={reset}><X className="mr-1 h-4 w-4"/>Filters wissen</Button>
          </div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
            <div className="relative sm:col-span-2"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400"/><input value={query} onChange={e=>setQuery(e.target.value)} placeholder="Naam, plaats, land of eigenaar…" className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-sm"/></div>
            <select value={country} onChange={e=>setCountry(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="">Alle landen</option>{countries.map(c=><option key={c.name} value={c.name}>{c.name} ({c.total})</option>)}</select>
            <select value={status} onChange={e=>setStatus(e.target.value)} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"><option value="all">Alle statussen</option>{Object.entries(statusLabel).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select>
            <div className="flex gap-2"><select aria-label="Minimaal laadvermogen" value={minPower} onChange={e=>setMinPower(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"><option value="0">Alle kW</option><option value="150">150+ kW</option><option value="250">250+ kW</option><option value="300">300+ kW</option><option value="400">400+ kW</option></select><select aria-label="Minimaal aantal laadpunten" value={minStalls} onChange={e=>setMinStalls(e.target.value)} className="min-w-0 flex-1 rounded-lg border border-slate-200 bg-white px-2 py-2 text-sm"><option value="0">Alle aantallen</option><option value="8">8+ stalls</option><option value="16">16+ stalls</option><option value="24">24+ stalls</option><option value="40">40+ stalls</option></select></div>
          </div>
          <div className="mt-3 max-h-72 overflow-y-auto rounded-xl border border-slate-100">
            {resultRows.map(c=><div key={keyOf(c)} className="flex items-center gap-2 border-b border-slate-100 px-3 py-2.5 last:border-0 hover:bg-slate-50">
              <button type="button" onClick={()=>setSelectedKey(keyOf(c))} className="min-w-0 flex-1 text-left"><span className="block truncate text-sm font-semibold">{c.name}</span><span className="block truncate text-xs text-slate-500">{[c.city,c.province,c.country].filter(Boolean).join(", ")||"Plaats onbekend"} · {statusLabel[c.status||"unknown"]||"Onbekend"}</span></button>
              <span className="hidden shrink-0 text-right text-xs text-slate-500 sm:block">{fmt(c.totalStalls)} stalls · {fmt(c.maxSpeedKw)} kW</span>
              <button type="button" aria-label={favorites.includes(keyOf(c))?"Verwijder favoriet":"Bewaar als favoriet"} onClick={()=>toggle(favorites,setFavorites,keyOf(c))} className="rounded-lg p-2 text-amber-600 hover:bg-amber-50"><Star className={`h-4 w-4 ${favorites.includes(keyOf(c))?"fill-current":""}`}/></button>
            </div>)}
            {filtered.length===0&&<p className="p-5 text-center text-sm text-slate-500">Geen locaties gevonden met deze filters.</p>}
          </div>
          {filtered.length>40&&<Button className="mt-3 w-full" variant="outline" onClick={()=>setShowAll(v=>!v)}>{showAll?"Toon minder":"Toon alle "+filtered.length+" resultaten"}</Button>}
        </section>

        {selected&&<section className="rounded-2xl border border-blue-200 bg-blue-50/40 p-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="mb-1 flex items-center gap-2"><MapPin className="h-5 w-5 text-blue-600"/><h3 className="text-lg font-bold">{selected.name}</h3></div><p className="text-sm text-slate-600">{[selected.city,selected.province,selected.country].filter(Boolean).join(", ")||"Locatie onbekend"}</p><Badge className="mt-2" variant="secondary">{statusLabel[selected.status||"unknown"]||"Onbekend"}</Badge></div>
            <div className="flex gap-2"><Button size="sm" variant="outline" onClick={()=>toggle(favorites,setFavorites,keyOf(selected))}><Star className={`mr-1 h-4 w-4 ${favorites.includes(keyOf(selected))?"fill-amber-400 text-amber-500":""}`}/>{favorites.includes(keyOf(selected))?"Favoriet":"Favoriet maken"}</Button><Button size="sm" variant="outline" onClick={()=>toggle(visited,setVisited,keyOf(selected))}>{visited.includes(keyOf(selected))?"✓ Bezocht":"Markeer bezocht"}</Button><Button size="icon" size="sm" variant="ghost" aria-label="Sluit details" onClick={()=>setSelectedKey("")}><X className="h-4 w-4"/></Button></div>
          </div>
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {[["Laadpunten",fmt(selected.totalStalls)],["Max. vermogen",selected.maxSpeedKw?selected.maxSpeedKw+" kW":"—"],["Generaties",(selected.versions||[]).join(", ")||"—"],["Stekkers",(selected.connectors||[]).join(", ")||"—"],["Eigenaar",selected.ownerName||"—"],["Trailerplekken",fmt(selected.trailerFriendlyStalls??selected.construction?.trailerFriendlyStalls)],["Laadtarief",selected.pricePerKwh===0?"GRATIS":typeof selected.pricePerKwh==="number"?selected.pricePerKwh.toLocaleString("nl-NL")+" "+(selected.priceCurrency||"EUR")+"/kWh":"—"],["Rolstoelplek",selected.construction?.wheelchairAccessible?"Ja":"Niet bevestigd"]].map(([label,value])=><div key={label} className="rounded-xl bg-white p-3"><div className="text-xs text-slate-500">{label}</div><div className="mt-1 break-words text-sm font-semibold">{value}</div></div>)}
          </div>
          {(selected.siteAmenities?.length||selected.construction?.siteAmenities?.length||selected.notes||selected.ownerWebsite)&&<div className="mt-3 space-y-1 text-sm text-slate-600">{(selected.siteAmenities??selected.construction?.siteAmenities??[]).length>0&&<p><strong>Voorzieningen:</strong> {(selected.siteAmenities??selected.construction?.siteAmenities??[]).join(", ")}</p>}{selected.notes&&<p><strong>Opmerking:</strong> {selected.notes}</p>}{selected.ownerWebsite&&<p><strong>Website:</strong> <a className="text-blue-700 underline" href={selected.ownerWebsite} target="_blank" rel="noreferrer">{selected.ownerWebsite}</a></p>}</div>}
          {selected.status!=="operational"&&<div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-3"><div className="font-semibold text-amber-900">Alternatieven in de buurt</div><p className="mb-2 text-xs text-amber-800">Hemelsbrede afstand; dit is geen berekende rijroute.</p>{alternatives.map(({charger,distance})=><button key={keyOf(charger)} type="button" onClick={()=>setSelectedKey(keyOf(charger))} className="flex w-full justify-between gap-3 border-t border-amber-100 py-2 text-left text-sm"><span className="font-medium">{charger.name}</span><span className="shrink-0 text-slate-600">{distance.toFixed(1).replace(".",",")} km · {fmt(charger.maxSpeedKw)} kW</span></button>)}{alternatives.length===0&&<p className="text-sm text-amber-800">Geen operationele alternatieven gevonden.</p>}</div>}
        </section>}

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 p-4">
            <div className="mb-3 flex items-center gap-2"><Trophy className="h-5 w-5 text-amber-500"/><h3 className="font-bold">Grootste locaties</h3></div>
            {biggest.map((c,i)=><button key={keyOf(c)} onClick={()=>setSelectedKey(keyOf(c))} className="flex w-full items-center justify-between gap-3 border-t border-slate-100 py-2 text-left text-sm"><span className="truncate">{i+1}. {c.name}</span><strong className="shrink-0">{fmt(c.totalStalls)} laadpunten</strong></button>)}
          </div>
          <div className="rounded-2xl border border-slate-200 p-4">
            <div className="mb-3 flex items-center gap-2"><Zap className="h-5 w-5 text-emerald-600"/><h3 className="font-bold">Hoogste laadvermogen</h3></div>
            {fastest.map((c,i)=><button key={keyOf(c)} onClick={()=>setSelectedKey(keyOf(c))} className="flex w-full items-center justify-between gap-3 border-t border-slate-100 py-2 text-left text-sm"><span className="truncate">{i+1}. {c.name}</span><strong className="shrink-0">{fmt(c.maxSpeedKw)} kW</strong></button>)}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-200 p-4">
          <div className="mb-3 flex items-center gap-2"><BarChart3 className="h-5 w-5 text-blue-600"/><h3 className="font-bold">Landen ontdekken</h3><span className="text-xs text-slate-500">Selecteer een land om de locaties te filteren</span></div>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{countries.slice(0,18).map(c=><button key={c.name} onClick={()=>{setCountry(c.name);setStatus("all");setSelectedKey("");}} className={`rounded-xl border p-3 text-left transition-colors hover:border-blue-300 hover:bg-blue-50 ${normalize(country)===normalize(c.name)?"border-blue-400 bg-blue-50":"border-slate-200 bg-slate-50"}`}><div className="flex justify-between gap-2 text-sm font-semibold"><span>{c.name}</span><span>{c.total}</span></div><div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-200"><div className="h-full rounded-full bg-blue-600" style={{width:Math.max(2,c.total/Math.max(1,countries[0]?.total||1)*100)+"%"}}/></div><div className="mt-1 text-xs text-slate-500">{c.active} operationeel · {c.building} in ontwikkeling · {c.closed} gesloten</div></button>)}</div>
        </section>

        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-2xl border border-slate-200 p-4">
            <div className="mb-2 flex items-center gap-2"><Bookmark className="h-5 w-5 text-blue-600"/><h3 className="font-bold">Mijn favorieten</h3><Badge variant="secondary">{favorites.length}</Badge></div>
            <p className="mb-3 text-xs text-slate-500">Je favorieten worden lokaal op dit apparaat bewaard.</p>
            <div className="max-h-60 space-y-1 overflow-y-auto">{chargers.filter(c=>favorites.includes(keyOf(c))).map(c=><div key={keyOf(c)} className="flex items-center gap-2 rounded-lg bg-slate-50 p-2"><button onClick={()=>setSelectedKey(keyOf(c))} className="min-w-0 flex-1 truncate text-left text-sm font-medium">{c.name}</button><button aria-label="Verwijder favoriet" onClick={()=>toggle(favorites,setFavorites,keyOf(c))}><X className="h-4 w-4 text-slate-400"/></button></div>)}{favorites.length===0&&<p className="text-sm text-slate-500">Nog geen favorieten. Klik op de ster bij een locatie.</p>}</div>
          </div>
          <div className="rounded-2xl border border-slate-200 p-4">
            <div className="mb-2 flex items-center gap-2"><Trophy className="h-5 w-5 text-amber-500"/><h3 className="font-bold">Mijn bezochte locaties</h3><Badge variant="secondary">{visited.length}</Badge></div>
            <p className="mb-3 text-xs text-slate-500">Vink een locatie pas aan nadat je er echt bent geweest.</p>
            <div className="max-h-60 space-y-1 overflow-y-auto">{chargers.filter(c=>visited.includes(keyOf(c))).map(c=><div key={keyOf(c)} className="flex items-center gap-2 rounded-lg bg-slate-50 p-2"><button onClick={()=>setSelectedKey(keyOf(c))} className="min-w-0 flex-1 truncate text-left text-sm font-medium">{c.name}</button><button className="text-xs text-slate-500" onClick={()=>toggle(visited,setVisited,keyOf(c))}>Ongedaan</button></div>)}{visited.length===0&&<p className="text-sm text-slate-500">Nog geen bezochte locaties aangevinkt.</p>}</div>
          </div>
        </section>

        <section className="rounded-2xl border border-amber-200 bg-amber-50/40 p-4">
          <div className="mb-2 flex items-center gap-2"><Radar className="h-5 w-5 text-amber-600"/><h3 className="font-bold">Netwerkwaakhond</h3><Badge variant="secondary">{attention.length} locaties</Badge></div>
          <p className="mb-3 text-xs text-slate-600">Locaties met een geregistreerde sluiting, werkzaamhedenstatus of onbekende status. Dit is geen voorspelling van storingen.</p>
          <div className="max-h-64 space-y-1 overflow-y-auto">{attention.slice(0,50).map(c=><button key={keyOf(c)} onClick={()=>setSelectedKey(keyOf(c))} className="flex w-full items-center justify-between gap-3 rounded-lg bg-white p-2 text-left text-sm"><span className="min-w-0 truncate font-medium">{c.name}</span><Badge variant="outline">{statusLabel[c.status||"unknown"]||"Onbekend"}</Badge></button>)}{attention.length===0&&<p className="text-sm text-slate-600">Geen geregistreerde aandachtspunten.</p>}</div>
        </section>

        <section className="rounded-2xl border border-slate-200 p-4">
          <div className="mb-2 flex items-center gap-2"><History className="h-5 w-5 text-blue-600"/><h3 className="font-bold">Wijzigingsgeschiedenis</h3><Badge variant="secondary">{history.length}</Badge></div>
          <p className="mb-3 text-xs text-slate-500">Werkelijk geregistreerde toevoegingen, verwijderingen en wijzigingen aan status, laadpunten of laadvermogen.</p>
          {historyLoading?<p className="text-sm text-slate-500">Geschiedenis laden…</p>:historyError?<p className="text-sm text-amber-800">{historyError}</p>:history.length?<div className="max-h-80 space-y-2 overflow-y-auto">{history.map(item=><div key={item.id} className="rounded-xl bg-slate-50 p-3"><div className="flex flex-wrap items-center justify-between gap-2"><div className="font-semibold text-sm">{item.chargerName}</div><time className="text-xs text-slate-500">{item.createdAt?new Date(item.createdAt.replace(" ","T")+(item.createdAt.endsWith("Z")?"":"Z")).toLocaleString("nl-NL"):"Datum onbekend"}</time></div><div className="mt-1 text-xs text-slate-600">{item.action==="create"?"Locatie toegevoegd":item.action==="delete"?"Locatie verwijderd":"Locatiegegevens gewijzigd"}</div>{Object.entries(item.changedFields||{}).slice(0,5).map(([field,value])=><div key={field} className="mt-1 text-xs text-slate-500"><span className="font-medium">{field}:</span> {readable(value)}</div>)}</div>)}</div>:<p className="text-sm text-slate-500">Er zijn nog geen relevante wijzigingen geregistreerd.</p>}
        </section>
        <div className="flex justify-end"><Button variant="outline" onClick={()=>onOpenChange(false)}>Sluiten</Button></div>
      </div>
    </DialogContent>
  </Dialog>;
}
