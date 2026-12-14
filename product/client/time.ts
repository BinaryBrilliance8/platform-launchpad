const DAY = 86400000;
export const STEP = 30 * 60000;
export const year = DAY * 365;
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
const knownZones = (Intl as any).supportedValuesOf?.('timeZone') as string[] | undefined;
export function zones(value: string) {
  return [...new Set([localZone(), value, 'UTC', ...(knownZones || [])])];
}
export function shiftDay(ymd: string, count: number) {
  return new Date(Date.parse(ymd) + count * DAY).toISOString().slice(0,10);
}
export function dayLabel(ymd: string, options: Intl.DateTimeFormatOptions) {
  return new Date(ymd).toLocaleDateString('en-US', {...options,timeZone:'UTC'});
}
const dateFormats = new Map<string, Intl.DateTimeFormat>();
export function wall(ms: number, zone: string) {
  let fmt = dateFormats.get(zone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-GB', {timeZone:zone, year:'numeric',month:'2-digit',day:'2-digit',
      hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
    dateFormats.set(zone,fmt);
  }
  const parts: Record<string,string> = {};
  for (const p of fmt.formatToParts(ms)) parts[p.type] = p.value;
  return {day:[parts.year,parts.month,parts.day].join('-'), min:+parts.hour*60 + +parts.minute};
}
export function clock(minutes:number, h24:boolean) {
  const hour = Math.floor(minutes/60)%24;
  const suffix = String(minutes%60).padStart(2,'0');
  return h24 ? String(hour).padStart(2,'0') + ':' + suffix :
    (hour%12 || 12) + ':' + suffix + (hour>=12?' PM':' AM');
}
export function label(iso: string,zone:string,h24:boolean,range=false) {
  const {day,min} = wall(Date.parse(iso),zone);
  const end = wall(Date.parse(iso)+STEP,zone);
  return {date:dayLabel(day,{weekday:'short',month:'short',day:'numeric'}),
    time:clock(min,h24) + (range?' – '+clock(end.min,h24):'')};
}
// Enumerate instants instead of applying a single UTC offset to an entire week.
// A gap has no mapping; at a repeated half-hour pick the first occurrence.
export function days(start:string,count:number,zone:string,phase=0) {
  const all = new Map<string,string>();
  const base = Date.parse(start);
  for(let t=base-DAY;t<base+(count+1)*DAY;t+=900000){
    const {day,min} = wall(t,zone);
    const key = day+'/'+min;
    if(min%30===phase&&!all.has(key)) all.set(key,new Date(t).toISOString());
  }
  return all;
}
export function initialSlots(zone:string){
  const now = Date.now();
  const tomorrow = shiftDay(wall(now,zone).day,1);
  const grid = days(tomorrow,7,zone);
  return [0,1,2,4].map((d,i)=>grid.get(shiftDay(tomorrow,d)+'/'+[600,780,660,870][i]))
    .filter((s):s is string=>!!s);
}
