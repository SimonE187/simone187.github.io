# Working on the site

How to preview, add and change things on [simoneldridge.net](https://simoneldridge.net). The site is built with [Jekyll](https://jekyllrb.com) and published by GitHub Actions on every push to `main`. This folder is left out of the published site (`exclude` in `_config.yml`); the tools that make the design viewer's data have their own guide in `tools/README.md`.

## Preview

```bash
bundle exec jekyll serve --livereload
```

Open http://localhost:4000. The page reloads when you save a file. Ctrl+C stops it.

| To see | Add to the command |
|---|---|
| Exactly what will go live | nothing |
| Unfinished log entries in `_drafts/` | `--drafts` |
| The two example files as well | `--drafts --unpublished` |

Run `bundle install` first on a new computer, or after `Gemfile` changes. Restart the preview after changing `_config.yml`.

## Add a project

Create `_projects/<short-name>.md`:

```markdown
---
title: Oscilloscope
kind: PCB · Test equipment
description: One or two short sentences shown on the home page
status: schematic
order: 1
page: true
design: /design/oscilloscope/
photos:
  - file: front.jpg
    alt: What the picture shows
  - file: back.jpg
    alt: What the picture shows
---
```

- It appears on the home page by itself. Delete the file to remove it.
- `kind` is the small label above the title. Leave it out for no label.
- `status` is the stage the project is at, from this list, in the order a board goes through them: `schematic`, `simulation`, `schematic-review`, `layout`, `layout-review`, `fabrication`, `assembly`, `bring-up`, `firmware`, `complete`. Hyphens show as spaces. Change it when the project moves on, usually alongside a log entry.
- `order` sets the position in the list, 1 at the top.
- `photos` is optional. Each one can also have `fill: true` (a real photo fills the whole panel, with its edges cropped) or `file_dark: name.webp` (a separate picture for dark mode). The files go in `images/<short-name>/`, the same name as the project file. The first is the main photo, and two or more become a slideshow with arrows. Photos that are listed but missing from the folder are skipped, and with none the row has no photo panel.
- The "updated" date comes from the project's newest log entry. To show a date before there is one, add `updated: 2026-12-17`.
- Add `published: false` to keep a project off the site while you work on it.
- Text below the second `---` is the write-up on the project's page, in Markdown, between the description and the design viewer.

### The project's page

Each project has a page at `/projects/<short-name>/`. With `page: true` the home page links to it (the title and the picture at the top), and "Write-ups are on the way." goes away once every project has one. Without it the page still exists for previewing, but nothing links to it and search engines are asked to skip it.

The page shows, from the top: the label, title, status and description; your text; the design viewer; the photos; and the project's log entries, newest first.

- `design` is the folder with the viewer's data, made by the tools in `tools/` (see `tools/README.md`). Leave it out for no viewer.
- `design_intro` is an optional sentence above the viewer.
- `design_facts` adds your own facts to the row above the viewer, after the measured ones (size, layers, parts). Put the part to show bold between `**`, for example `- "**Solid ground plane** on the bottom"`.
- The chips under the viewer and their write-ups are in `design/<short-name>/blocks.json`; see `tools/README.md`.
- A photo with `home_only: true` shows on the home page but not on the project's page (for a picture the viewer already shows, like the top-level schematic). `page_only: true` is the opposite.
- Photos on the page can have a `caption`, a `tag` (`assembly`, `render`, `bring-up` …) and a `date` (`2026-12`), shown when the photo is opened.

## Change the picture at the top of the home page

Set `featured:` in `_config.yml` to a project's file name without `.md`, then restart the preview. Leave it empty for no picture.

It shows that project's first photo, and links to the project. To use a different picture just for this spot, add this to the project's file, with the pictures in `images/<short-name>/`:

```markdown
feature:
  image: layout-light.webp
  image_dark: layout-dark.webp
  caption: layout
  alt: What the picture shows
```

`image_dark` and `caption` are optional. The caption is added after the project's name.

## Add a log entry

Recent updates only shows on the home page once there is at least one entry. Create `_posts/<date>-<short-title>.md`, for example `_posts/2026-12-17-schematic-revised.md`:

```markdown
---
title: Schematic revised after review
project: oscilloscope
---

Your text here, in Markdown.
```

- `project` is the project's file name without `.md`.
- It appears under Recent updates and on the project's page, and gets its own page.
- An entry dated in the future stays hidden, and waits for the first publish on or after that date.
- For an unfinished entry, use `_drafts/<short-title>.md` with no date in the name. Move it to `_posts/` and add the date when it's ready.

## Add an image to a log entry

Put it in `images/<project>/` and reference it from the entry:

```markdown
![What the picture shows](/images/oscilloscope/2026-12-17-front-end.jpg)
```

For any photo, including project photos, resize it and remove its location data first, working on copies:

```bash
mogrify -auto-orient -resize '2000x2000>' -strip -quality 85 *.jpg
```

## Where everything is

| To change | File |
|---|---|
| Name, role, the sentence under it, LinkedIn, form key, number of recent updates | `_config.yml` |
| Skills list | `_data/skills.yml` |
| Which project is pictured at the top | `featured:` in `_config.yml` |
| Colours, fonts, spacing | `assets/site.css` |
| Home page layout | `index.html` |
| Contact page | `contact.html` |
| Header and footer | `_includes/` |
| Page frame, log entry page, project page | `_layouts/` |
| Design viewer and photo gallery | `assets/design-viewer/`, `assets/photo-gallery/` |
| A project's schematic and board data | `design/<short-name>/` (made by `tools/`) |
| Publishing | `.github/workflows/pages.yml` |
