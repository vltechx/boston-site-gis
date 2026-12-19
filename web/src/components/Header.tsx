type HeaderProps = {
  title: string;
};

/** Props are the function's argument (Angular: @Input() title). Read-only: a component
 *  never changes its props; the parent passes new ones and React calls it again. */
export function Header({ title }: HeaderProps) {
  return (
    <header className="flex h-12 shrink-0 items-center border-b border-slate-200 bg-white px-4">
      <h1 className="text-base font-semibold text-slate-900">{title}</h1>
    </header>
  );
}
