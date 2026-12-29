import { addDays, dayMs, restLimit, scheduleSites, startOfWeek, workShifts } from "./schedule-calendar.mjs";
import { monthlyDays, nextMonth } from "./schedule-allowance.mjs";
import { restDatesOf, scheduleRows, withRestDates } from "./schedule-rules.mjs";
import { canAutoRest, coverageDay } from "./schedule-coverage.mjs";
import { standardsKey, workForWeek } from "./schedule-staffing.mjs";

// Small integral min-cost flow. A reverse edge lets an earlier flexible choice
// move when a later employee can only take one particular day.
function restNetwork() {
  const graph = [];
  const node = () => graph.push([]) - 1;
  const source = node(), sink = node();
  const link = (from, to, capacity, cost = 0) => {
    const forward = { from, to, capacity, cost, reverse:graph[to].length };
    graph[to].push({ from:to, to:from, capacity:0, cost:-cost, reverse:graph[from].length });
    graph[from].push(forward);
    return forward;
  };
  function solve() {
    for (;;) {
      const distance = Array(graph.length).fill(Infinity), path = [], queued = [];
      const queue = [source];
      distance[source] = 0;
      for (let index = 0; index < queue.length; index++) {
        const at = queue[index];
        queued[at] = false;
        for (const edge of graph[at]) {
          if (edge.capacity <= 0 || distance[at] + edge.cost >= distance[edge.to]) continue;
          distance[edge.to] = distance[at] + edge.cost;
          path[edge.to] = edge;
          if (!queued[edge.to]) {
            queue.push(edge.to);
            queued[edge.to] = true;
          }
        }
      }
      if (!path[sink]) return;
      for (let at = sink; at !== source;) {
        const edge = path[at];
        edge.capacity--;
        graph[at][edge.reverse].capacity++;
        at = edge.from;
      }
    }
  }
  return { node, link, solve, source, sink };
}

const matches = (row, date) => (new Date(date).getUTCDay() || 7) === row.restWeekday;
const eligible = row => row.siteId && !row.restChosen && !row.wishDates?.length;
function recordRest(row, date) {
  Object.assign(row, withRestDates(row, [...row.restDates,date], "auto"));
}

// Do not join the signed leave ledger to this optimization. The target is six
// even when the employee deliberately carried a positive or negative balance.
export function planMonth(profiles, records, month, from = month + "-01") {
  const start = month + "-01", end = nextMonth(month) + "-01";
  const days = [], weeks = new Map();
  const used = new Map(profiles.map(p => [p.id,0]));
  const workload = new Map();
  for (let date = start; date < end; date = addDays(date,1)) {
    const key = startOfWeek(date);
    const saved = records.get(key) ?? { rows:[], plans:[], settled:false };
    if (!weeks.has(key)) {
      // A split week keeps the other month's rest, daily exceptions and intent.
      const rows = saved.settled && date < from && addDays(key,6) < from
        ? saved.rows : scheduleRows(profiles,saved.rows,{applyDefaults:!saved.settled});
      weeks.set(key,{ ...saved, rows });
    }
    const doc = weeks.get(key);
    for (const row of doc.rows) if (used.has(row.id) && restDatesOf(row).includes(date)) used.set(row.id,used.get(row.id)+1);
    if (date < from) continue;
    if (!workload.has(key)) workload.set(key,workForWeek(records.get(standardsKey) ?? {},doc,key));
    days.push({date,rows:doc.rows,work:workload.get(key)});
  }

  // Protect the regular weekday first. A holiday never changes the target.
  for (const {date,rows,work} of days) {
    for (const row of rows) {
      if (!used.has(row.id) || !eligible(row) || !matches(row,date) || used.get(row.id)>=monthlyDays || row.restDates.includes(date)) continue;
      const members = rows.filter(r=>r.siteId===row.siteId);
      if (members.filter(r=>r.restDates.includes(date)).length >= restLimit(members.length)) continue;
      if (!canAutoRest(members,row,date,work,1)) continue;
      recordRest(row,date);
      used.set(row.id,used.get(row.id)+1);
    }
  }

  const { node,link,source,sink,solve } = restNetwork();
  const slots = new Map(), choices = [];
  for (const person of profiles) {
    const remaining = Math.max(0,monthlyDays-used.get(person.id));
    const targets = Array.from({length:remaining},(_,index)=>{
      const entry = node();
      // If total capacity is insufficient, prioritize those with fewer days.
      link(source,entry,1,(used.get(person.id)+index)*100_000_000);
      return { entry, center:(index+0.5)*days.length/remaining };
    });
    slots.set(person.id,targets);
  }
  const previous = records.get(startOfWeek(addDays(start,-1)))?.rows ?? [];
  const lookAhead = [end,addDays(end,1),addDays(end,2)];
  const rests = new Map(profiles.map(({id,restWeekday})=>[id,new Set([
    ...lookAhead.filter(day=>matches({restWeekday},day)),
    ...restDatesOf(previous.find(row=>row.id===id)),
    ...[...weeks.values()].flatMap(doc=>restDatesOf(doc.rows.find(row=>row.id===id))),
  ])]));
  for (const [index,{date,rows,work}] of days.entries()) {
    const all = node();
    const absent = rows.filter(row=>row.restDates.includes(date)).length;
    let vacancies = 0;
    for (const site of scheduleSites) {
      const place = node();
      const group = rows.filter(row=>row.siteId===site);
      const day = coverageDay(group,work,site,date);
      const limit = restLimit(group.length);
      // Increasing marginal cost evens out each site first and both sites
      // together second. Slot costs break remaining ties by individual spacing.
      for (let n=day.rest; n<limit; n++) {
        link(place,all,1,n*1_000_000);
        vacancies++;
      }
      for (const shift of workShifts) {
        const capacity = day[shift].length - Math.max(1,day.need?.[shift] ?? 0);
        if (capacity<=0) continue;
        const duty = node();
        link(duty,place,capacity);
        for (const row of day[shift]) {
          const targets = slots.get(row.id);
          if (!targets?.length || !eligible(row) || !canAutoRest(group,row,date,work,1)) continue;
          const choice = node();
          const edge = link(choice,duty,1);
          choices.push({edge,row,date});
          const gap = Math.min(4,...[...rests.get(row.id)].map(other=>Math.abs(Date.parse(date)-Date.parse(other))/dayMs));
          const spacing = [0,3000,220,25,0][gap];
          for (const {entry,center} of targets) {
            link(entry,choice,1,spacing+Math.round(Math.abs(index+0.5-center)*4));
          }
        }
      }
    }
    for (let n=0; n<vacancies; n++) link(all,sink,1,(n+absent)*50_000);
  }
  solve();
  for (const {edge,row,date} of choices) {
    if (!edge.capacity) recordRest(row,date);
  }
  return weeks;
}

// Serialized by the same advisory lock as ordinary edits. The high-water mark
// covers entire calendar months, not weekly rows. Clearing a rest is final.
export async function ensureRotaMonths(profiles, records, today, put) {
  const defaults = records.get("defaults");
  const policy = defaults?.cycle;
  if (!policy) return;
  const month = today.slice(0,7), last = nextMonth(month);
  let first = policy.through ? nextMonth(policy.through) : policy.start.slice(0,7);
  if (first < month) first = month;
  if (first > last) return;
  for (let target=first; target<=last; target=nextMonth(target)) {
    const planned = planMonth(profiles,records,target,today);
    for (const [week,doc] of planned) if (addDays(week,6)>=today) await put(week,doc);
  }
  await put("defaults",{...defaults,cycle:{...policy,through:last}});
}
