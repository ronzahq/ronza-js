import { getSession } from "./session";
import { SignedInShell } from "./signed-in-shell";

export default async function RootLayout({ children }) {
  const session = await getSession();
  return (
    <html lang="en">
      <body>
        {session ? <SignedInShell>{children}</SignedInShell> : children}
      </body>
    </html>
  );
}
