/**
 * The browser tab's title: `<screen> | zymase @ <repo>`, with the count of
 * jobs waiting for you in front when there are any (`(2) Bundles | zymase @
 * rjwebb/bobnet`). `screen` is the screen's name (`Bundles`, a bundle's
 * title, a job's command line), or empty while it loads; `repo` is the
 * server's `repo` (GitHub's owner/name, or the checkout directory's name), or
 * null before the server has said.
 * @param {{ screen: string, repo: string | null, waiting: number }} options
 * @returns {string}
 */
export function pageTitle({ screen, repo, waiting }) {
  const app = repo ? `zymase @ ${repo}` : "zymase";
  const title = screen ? `${screen} | ${app}` : app;
  return waiting ? `(${waiting}) ${title}` : title;
}
