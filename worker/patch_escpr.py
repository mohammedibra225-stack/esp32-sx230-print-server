import sys
from pathlib import Path


def replace_once(path: Path, old: str, new: str) -> None:
    source = path.read_text()
    if source.count(old) != 1:
        raise SystemExit(f"Expected exactly one patch location in {path}: {old!r}")
    path.write_text(source.replace(old, new, 1))


filter_path = Path(sys.argv[1])
replace_once(
    filter_path,
    "static int set_pips_parameter (filter_option_t *, EPS_OPT *);",
    "static int set_pips_parameter (filter_option_t *, EPS_OPT *, long, long);",
)
replace_once(
    filter_path,
    "if (set_pips_parameter (&fopt, &printOpt))",
    "if (set_pips_parameter (&fopt, &printOpt, width_pixel, height_pixel))",
)
replace_once(
    filter_path,
    "set_pips_parameter (filter_option_t *filter_opt_p, EPS_OPT *printOpt)",
    "set_pips_parameter (filter_option_t *filter_opt_p, EPS_OPT *printOpt, long width_pixel, long height_pixel)",
)
replace_once(
    filter_path,
    "jobAttr.feedDirection = EPS_FEEDDIR_PORTRAIT;",
    """jobAttr.feedDirection = getenv("EPSON_FEED_DIRECTION")
		&& !strcmp(getenv("EPSON_FEED_DIRECTION"), "landscape")
		? EPS_FEEDDIR_LANDSCAPE
		: getenv("EPSON_FEED_DIRECTION")
			&& !strcmp(getenv("EPSON_FEED_DIRECTION"), "portrait")
			? EPS_FEEDDIR_PORTRAIT
			: width_pixel > height_pixel
				? EPS_FEEDDIR_LANDSCAPE
				: EPS_FEEDDIR_PORTRAIT;""",
)

wrapper_path = Path(sys.argv[2])
orientation_options = """	{
		cups_option_t *options = NULL;
		int option_count = cupsParseOptions (argv[5], 0, &options);
		const char *orientation = cupsGetOption ("orientation-requested", option_count, options);
		const char *landscape = cupsGetOption ("landscape", option_count, options);

		if (orientation && (!strcmp (orientation, "4") || !strcmp (orientation, "5")))
			setenv ("EPSON_FEED_DIRECTION", "landscape", 1);
		else if (orientation && (!strcmp (orientation, "3") || !strcmp (orientation, "6")))
			setenv ("EPSON_FEED_DIRECTION", "portrait", 1);
		else if (landscape)
			setenv ("EPSON_FEED_DIRECTION", "landscape", 1);

		cupsFreeOptions (option_count, options);
	}

"""
replace_once(
    wrapper_path,
    "\tif (get_option_for_ppd (argv[0], &fopt))",
    orientation_options + "\tif (get_option_for_ppd (argv[0], &fopt))",
)
