# The issue template ships with the station

Dec 4, 2026, rjwebb/zymase#2.

The factory issue template, `.github/ISSUE_TEMPLATE/factory.yml`, is
generated from `SECTION_ORDER` (`issueTemplate()` in `lib/factory.mjs`), with
each section's description in a table beside it, its id the kebab-case of its
label, and `required: true` on exactly the `REQUIRED_SECTIONS`. So the
packet's sections are defined once, in the station, and a test holds this
repository's copy equal to the generated text byte for byte. `zymase init`
writes it, with a starter `.factory/config.json`, into a repository that
takes up the station, leaving a file that exists unless `--force` is given,
instead of the operator copying the template from another repository and
writing the config from the README. `zymase draft` still reads the target
repository's own copy, which may have drifted; `templateSections()` reads a
template's labels and required fields so that drift can be found.
