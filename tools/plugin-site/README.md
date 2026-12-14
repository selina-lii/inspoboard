# Local plugin site

The tools of the installed protocol 2 plugins (docs/PLUGIN-PROTOCOL-2.md) on a web page, outside the app: a question
box at the top, the results below as answers (the look of a Q&A site).

```sh
npm run plugin-site                       # the plugins in data/plugins (development)
npm run plugin-site -- --plugins <folder> # another plugins folder (for example the one in Settings › Plugins)
```

- It listens on 127.0.0.1 only, at a free port, and opens the browser with a secret token in the address. Each request
  needs the token: another program or web page cannot use the site.
- It has no vault. A tool gets only what you type into it on the page.
- The same rules as in the app: each plugin runs in the sandbox; an online plugin gets only its ticket; each fetch goes
  through the host checks and the network gate, and the page shows the request log.
- The site program itself has no network code but the local page: the network gate plugin does the fetches.
