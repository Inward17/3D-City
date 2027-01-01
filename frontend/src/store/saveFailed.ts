/** What to show for a change that is on screen but not in storage. Stays until it is dismissed. */
export function saveFailed(error: unknown): { saveProblem: string } {
  console.error('Not saved:', error);
  const why = error instanceof Error && error.message ? ` ${error.message}` : '';
  return { saveProblem: `Your last change was not saved.${why}` };
}
