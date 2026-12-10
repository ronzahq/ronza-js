# @ronza.ai/install

Add your Ronza agent to a website's code with one command, run in the project's folder:

```sh
npx @ronza.ai/install
```

It finds what the project is built with, shows the change as a diff, and makes it after you say yes. Then it
waits until Ronza sees the agent load on your website, and tells you.

Guides for doing the same by hand: https://ronza.ai/docs/install

## What a run does

1. Looks at the project in the current folder (or `--dir`).
2. Checks git. With uncommitted changes, or outside a git repository, it lists what it found and asks
   "Do you want to continue anyway?".
3. Recognises what the project is built with. If the agent is already there, it says so and adds nothing: the
   sign-in is then for checking that the agent loads, or for putting another agent in its place (see "Replacing
   the agent").
4. Shows the change as a diff and asks for a yes. Your agent's key is written as `pk_…` at this point.
5. Asks you to sign in to Ronza: it prints a one-time code and opens your browser, where you approve it and pick
   the agent. If the agent has both the chat bubble and Center stage switched on, it installs the chat bubble and
   says so; run it with `--channel center` for Center stage.
6. Adds the npm package when the project needs one, with the project's own package manager, and writes the files.
   The command is shown with the diff, and it runs no install scripts (`--ignore-scripts`; for yarn 3 and later,
   `YARN_ENABLE_SCRIPTS=false yarn add --mode=skip-build`; with yarn 2, which has no such way, the command is left
   to you). If anything fails, or you press Ctrl+C before it is done, every file is put back as it
   was, `package.json` and the lockfile included.
7. Says "Start your website and open a page", and waits up to 10 minutes for the agent to load there. It then
   prints `Seen on http://localhost:5173. The agent is installed.`, or the reason the agent was refused, with a
   link to the troubleshooting guide. A website where the agent was already live before the run does not count:
   it is named ("The agent is already loading on ..."), and the wait goes on. For your own machine, when the
   agent has loaded there before, it says so: "If that is this project, the agent is installed.".
8. Ends its sign-in and lists the files it changed and what is left for you: commit the change.

## What it never does

- It never commits, pushes, deploys or creates a branch.
- It never starts or builds your project, and it runs none of its scripts: the package is added with install
  scripts switched off.
- It never sends a file, a file name or anything else from your project anywhere. Its only calls are the sign-in,
  three reads about the agent you picked, and, for a project it does not recognise, one page of ronza.ai.
- It never keeps a credential on disk. The sign-in can only read one agent's install line, lasts at most one
  hour, lives in memory and is revoked when the run ends.
- It never changes anything in Ronza, and it calls no AI model: the changes are fixed rules.
- It never writes a script address that is not on `https://cdn.ronza.ai`, and never opens a sign-in page that is
  not on `https://app.ronza.ai`, whatever a server answers.

## What it can edit

| Project | Recognised by | The change |
|---|---|---|
| Plain HTML | `.html` pages, and no framework, static-site generator or include tool | the install line above `</body>` in each whole page, at any depth (up to 300 pages); never in a piece of a page, a template, an AMP page, or a page that a build wrote or that git ignores |
| React with Vite | `vite` and `react` | adds `@ronza.ai/react`; renders `<RonzaWidget />` once in the entry file, beside the root component |
| Next.js with an app folder | `next`, and an `app` or `src/app` folder | adds `@ronza.ai/react`; a new client component `ronza-chat` beside the root layout (the layout that renders `<html>`, wherever it is), rendered as the last child of its `<body>` |
| Astro | `astro` | the line, marked `is:inline`, above `</body>` in every `.astro` file under `src` that has a body of its own: layouts, pages, and components that hold a whole page |
| Express with Pug | `express` and `pug` | the script as the last child of `body` in the layout the other templates extend, and in each page that has a body of its own; emails are left alone |

An edit is made only at an exact, expected place: one `</body>`, one `render(...)`, one `<body>` element. When
several places fit (two layouts, say), it lists them and asks.

No page is passed over in silence. A page the installer cannot edit safely (two closing body tags, say) is named
with the reason before you say yes, the question becomes "The agent would be added to 5 of 7 pages. Add it to
these 5 anyway?", and the pages left out are listed again as the last thing it prints. A folder below the
project that is a project of another kind (an app kept beside the website) is named too, with a note to run the
installer in that folder; a folder whose `package.json` only holds tooling is part of the website.

For any other project (Vue, Angular, Next.js with a pages folder, Nuxt, SvelteKit, Remix, React Router in
framework mode, TanStack Start, Gatsby, Eleventy, Hugo, Jekyll and the rest) it changes nothing: it prints the address of the matching guide and a prompt for your coding assistant.

### Replacing the agent

Run the installer in a project that already has an agent, and choose another agent in the browser. The installer
says which agent is installed (by the last four characters of its key) and which one you chose, shows the change
as a diff, and asks "Replace it?". The change is the key and nothing else: wherever the old key is written in the
project's source (the install line's address, an `agentKey`, a constant), the new key is written, and the rest of
each line keeps its exact bytes. The shape that is installed is kept: Center stage stays Center stage. It must be
switched on for the agent you chose, and `--channel` cannot change it here. No package is added or removed. If a
write fails or you stop the run, every file is put back. Then the installer waits until the new agent is seen
loading, as after an install.

It does not replace anything when the project holds two different keys (remove one by hand first), or when the
key is not written in the source (it comes from a setting): then it only checks that the agent loads.

### A website that changes pages without loading them again

Some websites fetch the next page and swap it in, without a full load: Astro's `ClientRouter`, swup, Turbo,
Turbolinks, htmx with `hx-boost`, Barba, pjax. On such a website the agent shows on the first page a visitor opens
and is lost when they follow a link, until a page is loaded again. The line is still the right change, and the
installer makes it; it says so, before the yes and again at the end, when it finds one of these in the project.
A React or a Next.js app is not affected.

## Options

```
--dir <folder>          the project's folder (default: the current folder)
--framework <name>      skip the detection: html, react-vite, nextjs, astro, express-pug
--channel <name>        bubble or center; without it, the chat bubble when both are on
--dry-run               show the change and stop; needs no sign-in
--yes                   make the change without asking
--ignore-git-changes    go on when the project has uncommitted changes
--no-wait               do not wait for the agent to load on your website
--no-package-install    print the package manager's command instead of running it
--version, --help
```

Exit code 0: installed, or already installed. 1: an error, a no, or the agent was refused. 2: the project was not
recognised. 130: stopped with Ctrl+C.

### With no terminal

When nothing can be asked (a script, a coding assistant, CI), the installer never guesses:

- with uncommitted changes it stops, unless `--ignore-git-changes` is given;
- it prints the diff and stops, unless `--yes` (or `--dry-run`) is given;
- for the sign-in it prints an address that carries the code and opens no browser. A person still has to open it
  and approve. The same happens over SSH;
- when several places fit, it prints them and changes nothing.

## Requirements

Node 18 or newer. The package has no dependency: the program is one file, started by a small launcher.

## License

MIT. See [LICENSE](./LICENSE).
