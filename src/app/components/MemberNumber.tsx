/** The public membership number is separate from both the archive ID and the application reference. */
export function isMemberNumber(value: unknown): value is string {
  return typeof value === "string" && /^MF\d{8}$/.test(value);
}

export function MemberNumber({ value }: { value?: string }) {
  if (!isMemberNumber(value)) return null;
  return (
    <span className="block text-xs leading-5 text-muted-foreground">
      会员编号 <span className="select-all whitespace-nowrap font-medium tabular-nums text-foreground">{value}</span>
    </span>
  );
}
