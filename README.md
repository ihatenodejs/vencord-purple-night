# Purple Night

A Vencord theme for Discord and Equibop: dark plum panels floating over a dimmed dusk skyline, with one twilight violet accent.

![Purple Night wallpaper](assets/purple-night-skyline.jpg)

At this time, the theme only supports dark mode. I don't have plans to add support for a light mode.

## Requirements

- Equibop, or Vencord on Discord Web and the Discord desktop app.
- Discord set to the dark theme, or to dark with the Visual Refresh enabled. The theme remaps dark and Visual Refresh tokens and does not ship a light mode.

## Install

### From the theme file

1. Open Discord settings, then Vencord, then Themes.
2. Choose "Open Themes Folder".
3. Copy `PurpleNight.theme.css` into that folder.
4. Enable "Purple Night" in the Themes list.

### From QuickCSS

> [!IMPORTANT]
> This is **NOT RECOMMENDED**, and for good reason. This theme embeds a 400KB wallpaper, which will slow down the QuickCSS editor.
>
> I don't know why you would follow these steps, but they're here.

1. Open Discord settings, then Vencord, then Themes.
2. Paste the whole contents of `PurpleNight.theme.css` into the QuickCSS box at the top of that page.
3. Save, then reload with `Ctrl+R` (`Cmd+R` on macOS).

## Customize

Every knob is declared at the top of `src/purple-night.css`. Override any of them in QuickCSS after the theme loads, or edit the source and rebuild.

```css
:root {
  /* Stronger scrim when the skyline competes with chat text. */
  --pn-bg-dim: rgba(11, 6, 20, 0.56);
  /* Any image: a file next to the theme, or your own data URI. */
  --pn-wallpaper: url("my-skyline.jpg");
  --pn-accent: #7332ad;
}
```

| Variable | Default | What it controls |
|---|---|---|
| `--pn-wallpaper` | embedded dusk skyline | The image behind every pane |
| `--pn-bg-dim` | `rgba(11, 6, 20, 0.56)` | Scrim strength over the wallpaper |
| `--pn-bg-blur` | `0px` | Wallpaper blur. Keep it at `0` for a crisp skyline |
| `--pn-bg-saturation` | `0.95` | Wallpaper saturation |
| `--pn-bg-brightness` | `0.85` | Wallpaper brightness |
| `--pn-accent` | `#7332ad` | Primary button, switch, checkbox and radio fill |
| `--pn-accent-hover` | `#843ec4` | Hover fill for the same controls |
| `--pn-accent-text` | `#c997ff` | Accent text and icons on dark surfaces |

Raising `--pn-bg-dim` toward `1` fades the skyline out and leaves a plain dark plum app. Lowering it shows more of the photograph and costs text contrast over the bright horizon, so check a message list before keeping it.

## Build

The repository keeps the authoring copy in `src/purple-night.css` and the installable copy in `PurpleNight.theme.css`. Only the second one goes into Discord.

```bash
bun run build
```

The build reads `src/purple-night.css`, scales the wallpaper so its longest edge is 1600px with macOS `sips`, embeds it as a JPEG data URI in `--pn-wallpaper`, writes `PurpleNight.theme.css`, then verifies the metadata header, the brace balance, and the embedded image. On a machine without `sips` it embeds the original asset instead, which produces a larger file with the same result.

```bash
bun test
```

The test command runs `scripts/test-theme.mjs` against the built file.

## License

This project's code is licensed under the [Unlicense](UNLICENSE).

The wallpaper is **NOT** covered by this license, and is intended to be re-distributed seperately. It's an edited view of [GTA V's Los Santos](https://en.wikipedia.org/wiki/Los_Santos_(Grand_Theft_Auto)). I have been unable to find the original source of this wallpaper.