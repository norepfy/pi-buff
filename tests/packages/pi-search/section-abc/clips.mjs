// Review aids only. These do not score tasks, alter tool results, or go to Sol.
const excerpts={
  mdn: [
    /"active" time in milliseconds before the returned AbortSignal will abort\./i,
    /range of 0 and Number\.MAX_SAFE_INTEGER/i,
    /does not provide a way to cancel its timeout\./i,
    /Finishing the operation early, or aborting another signal combined with it through AbortSignal\.any\(\), does not cancel the timeout\./i,
    /use an AbortController with setTimeout\(\) instead, and call clearTimeout\(\) when the operation finishes\./i
  ],
  sqlite: [
    /will not be seen by the database connection that started the read transaction/i,
    /historic snapshot of the database prior to the changes implemented by Y/i,
    /The default transaction behavior is DEFERRED/i,
    /If the first statement after BEGIN DEFERRED is a SELECT, then a read transaction is started/i,
    /EXCLUSIVE and IMMEDIATE are the same in WAL mode, but in other journaling modes, EXCLUSIVE prevents other database connections from reading the database while the transaction is underway/i
  ],
  debian: [
    /od -A x -t x1z -v Display hexdump format output/i,
    /od -A o -t oS -w16 The default output format used by od/i,
    /Written by Jim Meyering/i
  ],
  django: [
    /the csrf_token template tag will not work if CsrfViewMiddleware\.process_view or an equivalent like csrf_protect has not run/i,
    /requires_csrf_token can be used to ensure the template tag does work/i,
    /never rejects an incoming request/i,
    /CSRF tokens are rotated each time a user logs in/i,
    /Any page with a form generated before a login will have an old, invalid CSRF token and need to be reloaded/i
  ],
  git: [
    /Drop the reflogs of all references from all worktrees/i,
    /This option limits the processing to reflogs from the current working tree only/i,
    /gc\.reflogExpire, which in turn defaults to 90 days/i,
    /gc\.reflogExpireUnreachable, which in turn defaults to 30 days/i
  ],
  go: [
    /added in go1\.19/i,
    /Duration\(math\.MinInt64\) is converted to Duration\(math\.MaxInt64\)/i,
    /reducing its magnitude by 1 nanosecond/i,
    /rounding d toward zero to a multiple of m/i,
    /If m <= 0, Truncate returns d unchanged/i
  ]
};
export function snippet(id,text) {
  const [source,...lines]=text.split("\n");
  const flat=lines.join(" ").replace(/\s+/g," ");
  return {source:source.slice(0,300),
    snippets:excerpts[id].flatMap(re=>flat.match(re)?.[0]??[])};
}
