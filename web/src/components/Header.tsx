type HeaderProps = {
  title: string;
};

const SOURCE_URL = 'https://github.com/vltechx/boston-site-gis';

/** Props are the function's argument (Angular: @Input() title). Read-only: a component
 *  never changes its props; the parent passes new ones and React calls it again. */
export function Header({ title }: HeaderProps) {
  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-4 border-b border-slate-200 bg-white px-4">
      <h1 className="text-base font-semibold text-slate-900">{title}</h1>
      {/* A learning prototype: the badge says so, and its tooltip has the full note that the data
          must not be used to plan digging. */}
      <p className="truncate text-xs text-slate-500">
        <span
          title="Prototype: incomplete data, not for excavation. Call Dig Safe (811) before digging."
          className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-800"
        >
          Prototype
        </span>
        <a href={SOURCE_URL} target="_blank" rel="noreferrer" className="ml-2 underline hover:text-slate-700">
          Source
        </a>
      </p>
    </header>
  );
}
