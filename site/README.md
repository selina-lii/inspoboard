# Download page

`index.html` is the whole page: no build step. It reads the releases of the GitHub repo in the browser and sorts
their files by system, version, and plugin (the file names of `scripts/release.mjs`). With no release yet, it shows how
to build from the source. `index.html?demo` shows made-up releases.

## Publish (free, GitHub Pages)

1. Repo → Settings → Pages → Source: **GitHub Actions**.
2. Push to `main` (or Actions → Pages → Run workflow). `.github/workflows/pages.yml` copies this folder, the README
   pictures (`docs/images`), and the app icon, and publishes them at `https://selina-lii.github.io/inspoboard/`.
3. Make a release: push a tag (`git tag v1.0.0 && git push origin v1.0.0`). `.github/workflows/release.yml` builds
   macOS (Apple silicon and Intel in one app) and makes a **draft** release. Check it, then click Publish: the page lists its files.

## Own domain

1. Buy a domain (for example at Cloudflare Registrar or Porkbun, about $10 a year).
2. DNS at the registrar:
   - Apex (`inspoboard.app`): four `A` records: `185.199.108.153`, `185.199.109.153`, `185.199.110.153`, `185.199.111.153`.
   - Or a subdomain (`www.inspoboard.app`): one `CNAME` record to `selina-lii.github.io`.
3. Repo → Settings → Pages → Custom domain: the name (a site published by a workflow needs no CNAME file), then "Enforce HTTPS" (after the certificate is ready).

Local preview: copy `docs/images/readme-*` into `site/images/` and the icon to `site/icon.png` (git ignores them),
then `python3 -m http.server` in `site/`.
