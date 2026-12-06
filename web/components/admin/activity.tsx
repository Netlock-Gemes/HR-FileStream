"use client";

import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { Still } from "@/components/cards";
import { Failed } from "@/components/states";
import { Pagination } from "@/components/video-index";
import { api, qs } from "@/lib/api";
import { bytes, clock } from "@/lib/format";
import { Picker } from "./media";
import { Account, ADMIN, ConfirmButton, Section, since } from "./ui";

type Play = {
  id: string; file: string; title: string; poster: string; who: string | null; account: string | null; ip: string;
  client: string; source: "site" | "stream"; started: number; last: number; seconds: number; position: number;
  duration: number; bytes: number; open: boolean;
};
type Stats = { plays: number; seconds: number; bytes: number; viewers: number; videos: number };
type ActivityData = {
  now: Play[]; days: number; keep_days: number; today: Stats; period: Stats;
  top_videos: { file: string; title: string; poster: string; plays: number; seconds: number; last: number }[];
  top_viewers: { who: string; account: string | null; plays: number; seconds: number; last: number }[];
  per_day: { day: string; plays: number; seconds: number }[];
};
type History = { items: Play[]; total: number; size: number };

const PERIODS = [
  { days: 1, label: "24 h" },
  { days: 7, label: "7 days" },
  { days: 30, label: "30 days" },
  { days: 90, label: "90 days" },
];
const SOURCES = [
  { value: "", label: "Everywhere" },
  { value: "site", label: "This website" },
  { value: "stream", label: "Apps and links" },
];
const TZ = typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC";

function hours(seconds: number) {
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  return `${(seconds / 3600).toFixed(seconds < 36000 ? 1 : 0)} h`;
}

/** "16 min ago" reads fine mid-sentence; a date keeps its capital. */
function lower(text: string) {
  return /^[A-Z][a-z]+ /.test(text) && /ago|now/i.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

function who(play: { who: string | null; ip?: string }) {
  return play.who ?? (play.ip ? `Guest ${play.ip}` : "Guest");
}

function when(timestamp: number) {
  const date = new Date(timestamp * 1000);
  const today = new Date().toDateString() === date.toDateString();
  const time = date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  return today ? `Today ${time}` : `${date.toLocaleDateString(undefined, { day: "numeric", month: "short" })} ${time}`;
}

export function ActivityTab() {
  const [days, setDays] = useState(7);
  const activity = useQuery({
    queryKey: ["admin", "activity", days],
    queryFn: () => api<ActivityData>(`${ADMIN}/activity${qs({ days, tz: TZ })}`),
    refetchInterval: 10_000,
    placeholderData: keepPreviousData,
  });
  const data = activity.data;
  const [filters, setFilters] = useState({ account: "", source: "", page: 1 });

  return (
    <Section
      title="Activity"
      count={data ? `${data.now.length} watching now` : undefined}
      action={
        <div className="flex rounded-[4px] bg-paper shadow-[inset_0_0_0_1px_var(--color-line)]" role="tablist" aria-label="Period">
          {PERIODS.map((period) => (
            <button
              key={period.days}
              role="tab"
              aria-selected={days === period.days}
              onClick={() => setDays(period.days)}
              className="h-9 rounded-[4px] px-3 text-[0.88rem] font-semibold aria-selected:bg-ink aria-selected:text-paper"
            >
              {period.label}
            </button>
          ))}
        </div>
      }
    >
      {activity.isError && !data && <Failed error={activity.error} retry={activity.refetch} />}
      {data && (
        <>
          <Now plays={data.now} />
          <Figures stats={data.period} today={data.today} days={days} />
          <PerDay rows={data.per_day} days={days} />
          <div className="mt-10 grid gap-10 lg:grid-cols-2">
            <TopVideos rows={data.top_videos} />
            <TopViewers rows={data.top_viewers} onPick={(account) => setFilters({ account, source: "", page: 1 })} />
          </div>
          <HistoryTable filters={filters} setFilters={setFilters} keepDays={data.keep_days} />
        </>
      )}
    </Section>
  );
}

function Heading({ children, note }: { children: React.ReactNode; note?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3 border-b border-line pb-2">
      <h2 className="text-[1.15rem] font-bold tracking-[-0.01em]">{children}</h2>
      {note && <span className="data text-[0.82rem] text-muted">{note}</span>}
    </div>
  );
}

function Now({ plays }: { plays: Play[] }) {
  return (
    <div className="mt-6">
      <Heading note="Updates every 10 seconds">Watching now</Heading>
      {plays.length === 0 ? (
        <p className="py-5 text-muted">Nobody is watching right now.</p>
      ) : (
        <ul>
          {plays.map((play) => {
            const share = play.duration ? Math.min(play.position / play.duration, 1) : 0;
            return (
              <li key={`${play.account ?? play.ip}-${play.file}`} className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 border-b border-line py-3 sm:grid-cols-[128px_minmax(0,1fr)_auto] sm:items-center">
                <a href={`/watch?id=${play.file}`} className="relative block overflow-hidden rounded-[3px]">
                  <Still src={play.poster} className="aspect-video" />
                </a>
                <div className="min-w-0">
                  <p className="flex items-center gap-2 font-bold">
                    <span className="relative flex size-2 shrink-0" aria-hidden>
                      <span className="absolute inset-0 animate-ping rounded-full bg-signal opacity-60 motion-reduce:animate-none" />
                      <span className="relative size-2 rounded-full bg-signal" />
                    </span>
                    {who(play)}
                  </p>
                  <p className="truncate text-[0.94rem]" title={play.title}>{play.title}</p>
                  <p className="data mt-0.5 text-[0.8rem] text-muted">
                    {play.client} · started {lower(since(play.started))}
                  </p>
                  {play.duration > 0 && (
                    <div className="mt-2 flex items-center gap-2 sm:hidden">
                      <Bar share={share} />
                    </div>
                  )}
                </div>
                <div className="hidden w-56 sm:block">
                  {play.duration > 0 ? (
                    <>
                      <Bar share={share} />
                      <p className="data mt-1 text-right text-[0.8rem] text-muted">
                        {play.source === "stream" ? "about " : ""}{clock(play.position)} / {clock(play.duration)}
                      </p>
                    </>
                  ) : (
                    <p className="data text-right text-[0.8rem] text-muted">{bytes(play.bytes) || "Starting"}</p>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function Bar({ share }: { share: number }) {
  return (
    <span className="block h-1 w-full overflow-hidden rounded-full bg-sunk" role="progressbar" aria-valuenow={Math.round(share * 100)} aria-valuemin={0} aria-valuemax={100}>
      <span className="block h-full rounded-full bg-signal" style={{ width: `${share * 100}%` }} />
    </span>
  );
}

function Figures({ stats, today, days }: { stats: Stats; today: Stats; days: number }) {
  const cells = [
    { label: "Plays", value: stats.plays.toLocaleString(), today: today.plays.toLocaleString() },
    { label: "Watched", value: hours(stats.seconds), today: hours(today.seconds) },
    { label: "Viewers", value: stats.viewers.toLocaleString(), today: today.viewers.toLocaleString() },
    { label: "Videos", value: stats.videos.toLocaleString(), today: today.videos.toLocaleString() },
    { label: "Data sent", value: bytes(stats.bytes) || "0 B", today: bytes(today.bytes) || "0 B" },
  ];
  return (
    <dl className="mt-10 grid grid-cols-2 border-t border-ink sm:grid-cols-5">
      {cells.map((cell) => (
        <div key={cell.label} className="border-b border-line py-3 pr-3 last:col-span-2 sm:border-r sm:last:col-span-1 sm:pl-3 sm:first:pl-0 sm:last:border-r-0">
          <dt className="text-[0.86rem] font-semibold text-muted">{cell.label}</dt>
          <dd className="data mt-1 text-[1.6rem] leading-none font-semibold tracking-[-0.02em]">{cell.value}</dd>
          {days !== 1 && <dd className="data mt-1.5 text-[0.78rem] text-muted">{cell.today} in the last 24 h</dd>}
        </div>
      ))}
    </dl>
  );
}

function PerDay({ rows, days }: { rows: ActivityData["per_day"]; days: number }) {
  // Fill the days with no plays, so the bars line up with the calendar
  const filled = useMemo(() => {
    const byDay = new Map(rows.map((row) => [row.day, row]));
    const list = [];
    for (let back = days - 1; back >= 0; back--) {
      const date = new Date(Date.now() - back * 86400_000);
      const key = date.toLocaleDateString("en-CA", { timeZone: TZ });
      list.push({ key, date, plays: byDay.get(key)?.plays ?? 0, seconds: byDay.get(key)?.seconds ?? 0 });
    }
    return list;
  }, [rows, days]);
  if (days === 1) return null;
  const top = Math.max(1, ...filled.map((row) => row.plays));
  const label = (date: Date) => date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return (
    <div className="mt-10">
      <Heading note={`Busiest day: ${top === 1 && !filled.some((row) => row.plays) ? "none yet" : `${top} plays`}`}>Plays per day</Heading>
      <div className="mt-4 flex h-28 items-end gap-[3px]" role="list" aria-label="Plays per day">
        {filled.map((row) => (
          <div key={row.key} role="listitem" className="group relative flex h-full min-w-0 flex-1 items-end" title={`${label(row.date)}: ${row.plays} plays, ${hours(row.seconds)}`}>
            <span
              className={`mx-auto block w-full max-w-12 rounded-t-[2px] ${row.plays ? "bg-ink group-hover:bg-signal" : "bg-line"}`}
              style={{ height: row.plays ? `${Math.max((row.plays / top) * 100, 4)}%` : "2px" }}
            />
            <span className="sr-only">{`${label(row.date)}: ${row.plays} plays`}</span>
          </div>
        ))}
      </div>
      <div className="data mt-1.5 flex justify-between text-[0.78rem] text-muted">
        <span>{label(filled[0].date)}</span>
        <span>Today</span>
      </div>
    </div>
  );
}

function TopVideos({ rows }: { rows: ActivityData["top_videos"] }) {
  return (
    <div>
      <Heading>Most watched</Heading>
      {rows.length === 0 && <p className="py-5 text-muted">No plays in this period.</p>}
      <ol>
        {rows.map((row, index) => (
          <li key={row.file} className="grid grid-cols-[1.5rem_72px_minmax(0,1fr)_auto] items-center gap-3 border-b border-line py-2.5">
            <span className="data text-[0.82rem] text-muted">{index + 1}</span>
            <a href={`/watch?id=${row.file}`} className="block overflow-hidden rounded-[3px]"><Still src={row.poster} className="aspect-video" /></a>
            <p className="truncate font-semibold" title={row.title}>{row.title}</p>
            <p className="data text-right text-[0.82rem]">
              {row.plays} {row.plays === 1 ? "play" : "plays"}
              <span className="block text-muted">{hours(row.seconds)}</span>
            </p>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TopViewers({ rows, onPick }: { rows: ActivityData["top_viewers"]; onPick: (account: string) => void }) {
  return (
    <div>
      <Heading>Viewers</Heading>
      {rows.length === 0 && <p className="py-5 text-muted">No plays in this period.</p>}
      <ul>
        {rows.map((row) => (
          <li key={row.who} className="flex items-center gap-3 border-b border-line py-2.5">
            <div className="min-w-0 flex-1">
              {row.account ? (
                <button
                  onClick={() => {
                    onPick(row.account!);
                    document.getElementById("history")?.scrollIntoView({ behavior: "smooth" });
                  }}
                  className="truncate font-semibold decoration-signal decoration-2 underline-offset-[3px] hover:underline"
                  title="Show their history"
                >
                  {row.who}
                </button>
              ) : (
                <p className="truncate font-semibold">Guest {row.who}</p>
              )}
              <p className="data text-[0.8rem] text-muted">Last {lower(since(row.last))}</p>
            </div>
            <p className="data text-right text-[0.82rem]">
              {row.plays} {row.plays === 1 ? "play" : "plays"}
              <span className="block text-muted">{hours(row.seconds)}</span>
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

type Filters = { account: string; source: string; page: number };

function HistoryTable({ filters, setFilters, keepDays }: { filters: Filters; setFilters: (value: Filters) => void; keepDays: number }) {
  const client = useQueryClient();
  const accounts = useQuery({ queryKey: ["admin", "accounts"], queryFn: () => api<{ accounts: Account[] }>(`${ADMIN}/accounts`) });
  const query = { account: filters.account, source: filters.source };
  const history = useQuery({
    queryKey: ["admin", "activity-history", filters],
    queryFn: () => api<History>(`${ADMIN}/activity/history${qs({ ...query, skip: (filters.page - 1) * 50 })}`),
    placeholderData: keepPreviousData,
    refetchInterval: 30_000,
  });
  const clear = useMutation({
    mutationFn: () => api<{ deleted: number }>(`${ADMIN}/activity/history${qs(query)}`, { method: "DELETE" }),
    onSuccess: (result) => {
      toast(`Deleted ${result.deleted.toLocaleString()} ${result.deleted === 1 ? "entry" : "entries"}`);
      client.invalidateQueries({ queryKey: ["admin", "activity"] });
      client.invalidateQueries({ queryKey: ["admin", "activity-history"] });
    },
    onError: (error) => toast.error(error.message),
  });
  const people = [
    { value: "", label: "Everyone" },
    { value: "guest", label: "Guests (no login)" },
    ...(accounts.data?.accounts ?? []).map((account) => ({ value: account.id, label: account.username })),
  ];
  const items = history.data?.items ?? [];
  const pages = history.data ? Math.max(1, Math.ceil(history.data.total / history.data.size)) : 1;
  const filtered = filters.account || filters.source;

  return (
    <div id="history" className="mt-12 scroll-mt-24">
      <Heading note={`${history.data?.total.toLocaleString() ?? "…"} sessions, kept ${keepDays} days`}>Watch history</Heading>
      <div className="flex flex-wrap items-center gap-2 py-3">
        <Picker label="Viewer" value={filters.account} options={people} onChange={(account) => setFilters({ ...filters, account, page: 1 })} />
        <Picker label="Where" value={filters.source} options={SOURCES} onChange={(source) => setFilters({ ...filters, source, page: 1 })} />
        {items.length > 0 && (
          <ConfirmButton onConfirm={() => clear.mutate()} confirm={filtered ? "Delete these entries?" : "Delete all history?"} className="btn btn-line ml-auto h-9 min-h-0 px-2.5 text-sm text-alarm">
            <Trash2 className="size-4" /> {filtered ? "Delete these" : "Clear history"}
          </ConfirmButton>
        )}
      </div>
      {history.isError && <Failed error={history.error} retry={history.refetch} />}
      <table className="w-full border-t border-ink text-left">
        <thead className="data text-[0.82rem] text-muted">
          <tr className="border-b border-line">
            <th className="hidden py-2 pr-3 font-normal sm:table-cell">When</th>
            <th className="py-2 pr-3 font-normal">Viewer</th>
            <th className="py-2 pr-3 font-normal">Video</th>
            <th className="hidden py-2 pr-3 font-normal md:table-cell">Watched</th>
            <th className="hidden py-2 font-normal lg:table-cell">Device</th>
          </tr>
        </thead>
        <tbody className={history.isPlaceholderData ? "opacity-60" : ""}>
          {items.map((play) => (
            <tr key={play.id} className="border-b border-line align-top">
              <td className="data hidden py-2.5 pr-3 text-[0.82rem] whitespace-nowrap text-muted sm:table-cell">{when(play.started)}</td>
              <td className="py-2.5 pr-3 font-semibold">
                <span className="block max-w-36 truncate">{who(play)}</span>
                <span className="data block text-[0.78rem] font-normal whitespace-nowrap text-muted sm:hidden">{when(play.started)}</span>
              </td>
              <td className="py-2.5 pr-3">
                <a href={`/watch?id=${play.file}`} className="line-clamp-2 decoration-signal decoration-2 underline-offset-[3px] hover:underline">{play.title}</a>
                <span className="data block text-[0.78rem] text-muted md:hidden">{hours(play.seconds)} · {play.client}</span>
              </td>
              <td className="data hidden py-2.5 pr-3 text-[0.82rem] whitespace-nowrap md:table-cell">
                {hours(play.seconds)}
                {play.duration > 0 && <span className="block text-muted">reached {Math.round((play.position / play.duration) * 100)}%</span>}
              </td>
              <td className="hidden py-2.5 text-[0.86rem] lg:table-cell">
                {play.client}
                <span className="data block text-[0.78rem] text-muted">{play.source === "site" ? "Website player" : bytes(play.bytes) || "Stream link"}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {history.data && items.length === 0 && (
        <p className="py-6 text-muted">{filtered ? "Nothing matches these filters." : "No one has watched anything yet. Plays show up here within a minute."}</p>
      )}
      {pages > 1 && (
        <Pagination page={filters.page} pages={pages} hrefFor={(page) => `#activity-${page}`} onPage={(page) => setFilters({ ...filters, page })} />
      )}
    </div>
  );
}
