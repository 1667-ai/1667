/** The section that the next settings page shows first. Only views that
 * download on demand import this file, so the first load does not hold it. */
let firstSection: string | null = null;

export function showSectionFirst(title: string): void {
  firstSection = title;
}

/** True once for the section that `showSectionFirst` named. */
export function takeFirstSection(title: string): boolean {
  if (firstSection !== title) return false;
  firstSection = null;
  return true;
}
