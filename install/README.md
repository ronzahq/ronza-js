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
| Plain HTML | `.html` pages, and no framework, static-site generator, include tool or server that renders templates | the install line above `</body>` in each whole page, at any depth (up to 300 pages); never in a piece of a page, a template, an AMP page, a page that a build or a documentation generator wrote, or a page that git ignores |
| React with Vite | `vite` and `react` | adds `@ronza.ai/react`; renders `<RonzaWidget />` once in the entry file, beside the root component |
| Next.js with an app folder | `next`, and an `app` or `src/app` folder | adds `@ronza.ai/react`; a new client component `ronza-chat` beside the root layout (the layout that renders `<html>`, wherever it is), rendered as the last child of its `<body>` |
| Astro | `astro` | the line, marked `is:inline`, above `</body>` in every `.astro` file under `src` that has a body of its own: layouts, pages, and components that hold a whole page |
| Express with Pug | `express` and `pug` | the script as the last child of `body` in the layout the other templates extend; or, on a website with no layout, one line at the end of the partial that most pages include; emails and pages shown inside a frame are left alone |

An edit is made only at an exact, expected place: one `</body>`, one `render(...)`, one `<body>` element. When
several places fit (two layouts, say), it lists them and asks.

No page is passed over in silence. A page the installer cannot edit safely (two closing body tags, say) is named
with the reason before you say yes, the question becomes "The agent would be added to 5 of 7 pages. Add it to
these 5 anyway?", and the pages left out are listed again as the last thing it prints. A folder below the
project that is a project of another kind (an app kept beside the website) is named too: with a note to run the
installer in that folder when it is a kind the installer edits, otherwise with the address of the guide for that
kind. A folder whose `package.json` only holds tooling is part of the website. When an Express
and Pug project has three templates or fewer beside such a folder, the website may be that other project: the
installer says so and asks before it changes anything here (with no terminal it changes nothing).

Pages that a program wrote and says so (a `<meta name="generator">` tag, or a footer such as "Documentation
generated by JSDoc") are left out as a group, "169 pages written by JSDoc": the line belongs in the generator's
template. A project with no other pages is not changed.

A list longer than the screen should hold is cut ("and 388 more"). `--list-pages` prints every page of the plan:
what would be changed, what is left out and why, and the separate projects. It changes nothing.

For any other project (Vue, Angular, Next.js with a pages folder, Nuxt, SvelteKit, Remix, React Router in
framework mode, TanStack Start, Gatsby, Eleventy, Hugo, Jekyll and the rest) it changes nothing: it prints the address of the matching guide and a prompt for your coding assistant.
A website whose pages a server renders from templates is named by its server and template engine ("an Express app
with EJS templates") and is one of these: its `.html` files under `views`, `templates` or `layouts` are templates,
not plain pages. A project that is not a website (an Electron app, a browser extension, a Cordova or Capacitor app)
is named and not edited.

### Sign-in, payment and administrator pages

A chat agent's script should not run on a page that shows passwords, payment details or other people's data
unless you decide that it should. So the installer leaves such pages out of its plan and names them under their
own heading, each with the reason. A page is one of them by what it is:

- by what is in it, whatever it is called: a password field, a payment card field (`autocomplete="cc-number"`, or
  a field named for the card's number or security code) or a one-time-code field. A home page that holds the
  login form is a sign-in page ("it has a password field");
- by a name that leaves no doubt, as a whole word of a folder or file name: `login`, `signin`, `sign-in`, `logout`,
  `signup`, `register`, `registration`, `2fa`, `mfa`, `otp`, `reset-password`, `forgot-password`,
  `change-password`, `checkout`, `admin`, `administrator`, `superuser`, `impersonate`, `backend` ("its name says
  sign-in").

Words that ordinary pages have too (`password`, `card`, `payment`, `billing`, `subscription`, `account`,
`dashboard`, `verify`) do not decide by themselves: `password-generator/index.html` and `css-cookbook/card.html`
are ordinary pages unless such a field is in them. A wrong guess costs nothing: the page is named, and you can add
the line to it by hand.

A layout or partial that holds such a form (a login box in the header of every page) is another matter: its
pages are ordinary pages. The form may be in the file itself or in a file it includes. A Pug `include` is followed
through every include below it; a form inside a `mixin` counts only where the mixin is called (`+name`), so a
layout that includes a file of mixins for its pages to call holds no form. The components an Astro or Next.js
layout renders are followed through the project's imports by name: a layout that imports `AuthProvider` from a
file is asked about only if `AuthProvider`, or something it renders, holds the field, and not for a `LoginForm`
that the same file exports for the login page. Imports are found by relative path, by the `baseUrl` and `paths` of
`tsconfig.json` or `jsconfig.json`, and through index files that pass a name on (`export { Header } from
'./header'`, `export * from './header'`). The plan says so before the diff and names the file the field is in, "Every page of
this website has a sign-in form, in views/partials/header.pug (it has a password field), which views/layout.pug
includes", and asks "Add the agent to a layout that holds a sign-in form?", where the answer is no unless you say
yes. `--yes` does not answer it: with no terminal, or with `--yes`, nothing is changed and the last line says to
run again with `--include-sensitive-pages`. A dry run asks nothing, so it says in one line that a real run asks
this and what `--yes` does.

A layout or partial that mostly such pages use is not offered at all. One that a few of them share with the rest
of the website is used, and the plan names those pages: the line will be on them too, because they share the file.
`--include-sensitive-pages` switches all of this off. With React and Next.js the agent is rendered once for the
whole app, so the plan names the app's sign-in, payment and administrator screens (route and page files, by the
same rule) and says how to keep the launcher off one: `Ronza('hide')` there, or render the agent only in the
public part of the app.

A Next.js app can have more than one root layout (route groups with a layout each). The agent is on the pages
below the layout that is changed and on no others, so the plan then says which parts of the app get the agent and
which do not, with the root layout each of those has instead, and it names only the sign-in and administrator
screens of the part that gets the agent.

### Large projects

The installer looks for the one place the pages already share. In an Express and Pug website that is a layout
when most pages extend one; otherwise the partial that most pages include at the end of their body (at least 60%
of the pages, and at least 5 of them). The line then goes into that one file, and the plan says so: "The line goes
into views/common/scripts.pug, which 190 of your 230 pages include." What that does not reach is listed in groups,
with the first five pages of each: for another shared partial the installer asks whether to add the line there
too (the answer is no unless you say yes, and `--yes` does not say it); pages that share nothing are left for you.

A change of more than 20 files is not offered as an ordinary yes. The installer shows the first three diffs and
the count, says that one shared place would be better, and asks "Change all N files?", where the answer is no
unless you say yes. With no terminal it makes such a change only with `--allow-many-files`. At the end it names at
most ten files; `git status` shows them all.

### A Content Security Policy

A website that sends a Content Security Policy blocks the agent until the policy allows two addresses:
`https://cdn.ronza.ai` under `script-src`, and `https://widget.ronza.ai` under `frame-src`. The installer looks for
a policy in the project (helmet in any file of a server, a `Content-Security-Policy` header set in server code, in
`next.config` or a Next.js middleware, or in a host's headers file, a meta tag) and, when it finds one that does
not name both, says so with the file and the line, before the yes and again at the end. A header set on one route
is reported as "on some pages". A header that is written counts wherever its value is kept: in a list of headers
held in a variable and handed to the response later, or with a value the installer cannot read (another file, a
function), because a policy it missed would block the agent without a word. Nothing is said where the name is only
read or listed, as in a tool that checks other websites for it (a table of header names, a lookup, a comparison),
for text that merely looks like a policy (a list of example headers), or for `helmet()` with no word about a policy
in a helmet older than version 4, which sent none. A policy that restricts neither scripts nor frames
(`frame-ancestors` alone) is not reported. It never changes the policy: add the two addresses there yourself.

A header set by a constant that holds its name (`const POLICY_HEADER = 'Content-Security-Policy'`, then
`setHeader(POLICY_HEADER, policy)`) is found like one set by its name. The name as a property of a TypeScript
`interface` or `type` sets nothing, and nothing is said about it.

Astro can write a policy itself: with `csp` switched on in `astro.config` (`experimental.csp` from Astro 5.9,
`security.csp` in Astro 6), every built page gets a policy that allows the site's own scripts only. Astro's
documentation says that external scripts are not supported out of the box and that the addresses scripts may come
from are listed in `scriptDirective.resources`, where `'self'` has to be repeated to be kept. The installer says so
before the change, with the file and the line, and prints what to add:
`csp: { scriptDirective: { resources: ["'self'", "https://cdn.ronza.ai"] } }`, and `frame-src
https://widget.ronza.ai` in `directives` when those restrict frames. Astro does not apply this policy in `astro
dev`, so an agent that shows there can still be blocked on the built website.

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

## Options

```
--dir <folder>          the project's folder (default: the current folder)
--framework <name>      skip the detection: html, react-vite, nextjs, astro, express-pug
--channel <name>        bubble or center; without it, the chat bubble when both are on
--dry-run               show the change and stop; needs no sign-in
--yes                   make the change without asking
--ignore-git-changes    go on when the project has uncommitted changes
--allow-many-files      make a change of more than 20 files without asking about it
--include-sensitive-pages
                        also change sign-in, payment and administrator pages
--list-pages            print every page of the plan and stop; changes nothing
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
- when several places fit, it prints them and changes nothing;
- sign-in, payment and administrator pages are never changed, and neither is a layout that holds a sign-in form,
  unless `--include-sensitive-pages` is given;
- a change of more than 20 files is made only with `--allow-many-files`.

## Known limits

- A Content Security Policy warning can be one too many when the header's name is a key whose value the installer
  cannot read. Three shapes of a tool that only checks other websites for the header are warned about for that
  reason: the name with a function imported from another file (`'content-security-policy': checkPolicy`), with a
  translated label (`'Content-Security-Policy': t('headers.policy')`), and with a schema
  (`'content-security-policy': z.string()`). The warning changes nothing, and the install goes on.
- A sign-in form that a layout shows through its components is looked for at most 4 imports away from the layout,
  and in at most 200 files, nearest first. A form further away is not found.
- A form reached through a path that is built when the program runs (a dynamic import of a computed path, a
  component chosen by a name kept in a string) is not found. A dynamic import whose path is written out
  (`import('./login-dialog')`) is followed, and that file is taken whole.
- A file that is not JavaScript or TypeScript (`.astro`, `.vue`, `.svelte`, `.mdx`), or that cannot be read as
  code, is taken whole: every component it imports counts, whether it is shown or not. This can ask about a form
  that is not on every page; it never passes one over.
- `tsconfig.json` is read in the project's folder only. `baseUrl` and `paths` that come from a file it `extends`
  are not read; `@/` and `~/` are then tried from `src` and from the project's folder.

## Requirements

Node 18 or newer. The package has no dependency: the program is one file, started by a small launcher.

## License

MIT. See [LICENSE](./LICENSE).
