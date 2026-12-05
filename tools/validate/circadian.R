# tools/validate/circadian.R - reference side of the MCTQ backtest.
# Runs the ORIGINAL {mctq} CRAN package (ropensci/mctq) on the per-group means written
# by tools/validate/circadian.mjs and writes msl / sd_week / msf_sc / sjl_rel results.
# Setup: install.packages("mctq", lib = Sys.getenv("R_LIBS_USER"))
# Usage: Rscript circadian.R in.csv out.csv
args <- commandArgs(trailingOnly = TRUE)
suppressPackageStartupMessages(library(mctq))
d <- read.csv(args[1])
h <- function(x) hms::hms(seconds = round(x * 3600, 6))
du <- function(x) lubridate::dseconds(round(x * 3600, 6))
msw <- msl(h(d$soW), du(d$sdW))
msf <- msl(h(d$soF), du(d$sdF))
sdw <- sd_week(du(d$sdW), du(d$sdF), rep(5L, nrow(d)))
sc <- msf_sc(msf, du(d$sdW), du(d$sdF), sdw, rep(FALSE, nrow(d)))
sj <- sjl_rel(msw, msf)
out <- data.frame(id = d$id, msw = as.numeric(msw) / 3600, msf = as.numeric(msf) / 3600,
                  sdWeek = as.numeric(sdw) / 3600, msfSc = as.numeric(sc) / 3600,
                  sjlRel = as.numeric(sj) / 3600)
write.csv(out, args[2], row.names = FALSE)
