# Literata

`Literata-Latin*.woff2` and `Literata-Extended*.woff2` come from the variable fonts
(`opsz` 7–72, `wght` 200–900) in Google Fonts' repository, `ofl/literata/Literata[opsz,wght].ttf` and
`ofl/literata/Literata-Italic[opsz,wght].ttf` at https://github.com/google/fonts (commit
`ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9`).

For each style, use FontTools 4.69.1 and Brotli 1.2.1 with
`pyftsubset SOURCE --flavor=woff2 --layout-features='*' --no-recalc-timestamp --unicodes=RANGE --output-file=DEST.woff2`.
Use the corresponding `LATIN` or `EXTENDED` range from `src/theme.ts`. The two subsets cover
the original character map together and keep both variation axes.

Copyright 2017 The Literata Project Authors (https://github.com/googlefonts/literata).
Licensed under the SIL Open Font License 1.1; see `OFL.txt`.
