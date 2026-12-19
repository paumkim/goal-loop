export const USAGE_HTML_REL = ".goal-loop/usage/report.html"
export const USAGE_HTML_TEMP_CHECK_REL = ".goal-loop/usage/.report.html.tmp-check"

export interface UsageReportHtmlOptions {
  readonly projectRoot: string
  /** The caller has already applied the repository ignore/tracked-state gate. */
  readonly ignoreCovered: boolean
  readonly env?: NodeJS.ProcessEnv
}

/**
 * The standalone CLI owns the renderer so a copied bin/goal-loop.mjs remains self-contained.
 * Calling its in-process entry point shares that implementation without spawning a process per event.
 */
export async function writeUsageReportHtml(options: UsageReportHtmlOptions): Promise<void> {
  const { runCli } = await import("../../bin/goal-loop.mjs")
  const htmlCliOptions = { cwd: options.projectRoot, env: options.env, htmlIgnoreCovered: options.ignoreCovered }
  const htmlResult = await runCli(["usage", "--html", "--repo", options.projectRoot], htmlCliOptions)
  if (htmlResult.code !== 0) throw new Error(htmlResult.stderr.trim() || "usage HTML report failed")
}
