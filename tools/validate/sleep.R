# tools/validate/sleep.R - runs the ORIGINAL R implementations on inputs written
# by tools/validate/sleep.mjs and writes their outputs as CSV next to the inputs.
#   GGIR  : R/CalcSleepRegularityIndex.R (sourced from a clone of wadpac/GGIR)
#           + the SRI2 summary of R/g.part6.R (filter frac_valid > 2/3, weighted mean)
#   mctq  : CRAN package {mctq} (ropensci/mctq)
#   nocturn: R/sleep_metrics.R etc. (sourced from a clone of chronopsychiatry/AMBIENT-BD-nocturn)
# Usage: Rscript sleep.R <workdir> <GGIR_DIR> <NOCTURN_DIR>
args <- commandArgs(trailingOnly = TRUE)
wd <- args[1]; ggir <- args[2]; noct <- args[3]
suppressPackageStartupMessages({ library(mctq); library(dplyr); library(lubridate) })

# ---- GGIR SRI ---------------------------------------------------------------
source(file.path(ggir, "R", "CalcSleepRegularityIndex.R"))
cases <- read.csv(file.path(wd, "sri_cases.csv"), stringsAsFactors = FALSE)
res <- data.frame(case = character(), ggir_sri = numeric(), ggir_ndaypairs = integer())
perday <- NULL
for (cs in cases$case) {
  d <- read.csv(file.path(wd, paste0("sri_", cs, ".csv")), stringsAsFactors = FALSE)
  # time = local wall clock written as UTC so that there is no DST in R
  data <- data.frame(time = as.POSIXct(d$time, tz = "UTC", format = "%Y-%m-%dT%H:%M:%S"),
                     sleep = ifelse(is.na(d$sleep), 0, d$sleep),
                     invalid = ifelse(is.na(d$sleep), 1, 0))
  SRI <- CalcSleepRegularityIndex(data = data, epochsize = 60, desiredtz = "UTC")
  if (is.data.frame(SRI)) {
    perday <- rbind(perday, data.frame(case = cs, i = seq_len(nrow(SRI)), sri = SRI$SleepRegularityIndex, frac = SRI$frac_valid))
    SRI <- SRI[which(SRI$frac_valid > 2/3), ]  # includecrit.part6[1] default
    v <- if (nrow(SRI) > 0) weighted.mean(x = SRI$SleepRegularityIndex, w = SRI$frac_valid) else NA
    res <- rbind(res, data.frame(case = cs, ggir_sri = v, ggir_ndaypairs = nrow(SRI)))
  } else res <- rbind(res, data.frame(case = cs, ggir_sri = NA, ggir_ndaypairs = 0))
}
write.csv(res, file.path(wd, "out_ggir.csv"), row.names = FALSE)
write.csv(perday, file.path(wd, "out_ggir_perday.csv"), row.names = FALSE)

# ---- mctq --------------------------------------------------------------------
m <- read.csv(file.path(wd, "mctq_cases.csv"))
H <- function(s) hms::hms(as.numeric(s))
D <- function(s) lubridate::dseconds(as.numeric(s))
sd_w <- sdu(H(m$soW), H(m$seW)); sd_f <- sdu(H(m$soF), H(m$seF))
msw <- msl(H(m$soW), sd_w); msf <- msl(H(m$soF), sd_f)
sdwk <- sd_week(sd_w, sd_f, m$wd)
out <- data.frame(
  id = m$id,
  sdW = as.numeric(sd_w), sdF = as.numeric(sd_f), msw = as.numeric(msw), msf = as.numeric(msf),
  sdWeek = as.numeric(sdwk),
  msfSc = as.numeric(msf_sc(msf, sd_w, sd_f, sdwk, rep(FALSE, nrow(m)))),
  sjlRel = as.numeric(suppressMessages(sjl_rel(msw, msf))),
  sjl = as.numeric(suppressMessages(sjl(msw, msf))),
  sjlScRel = as.numeric(suppressMessages(sjl_sc_rel(H(m$soW), H(m$seW), H(m$soF), H(m$seF)))),
  sjlSc = as.numeric(suppressMessages(sjl_sc(H(m$soW), H(m$seW), H(m$soF), H(m$seF))))
)
write.csv(out, file.path(wd, "out_mctq.csv"), row.names = FALSE)

# ---- nocturn CPD -------------------------------------------------------------
for (f in c("data_checks.R", "time_utils.R", "compliance.R", "sleep_metrics.R")) source(file.path(noct, "R", f))
cc <- read.csv(file.path(wd, "cpd_cases.csv"), stringsAsFactors = FALSE)
cres <- NULL
for (cs in unique(cc$case)) {
  s <- cc[cc$case == cs, ]
  sessions <- data.frame(time_at_midsleep = s$time_at_midsleep, is_workday = as.logical(s$is_workday),
                         night = as.Date(s$night), sleep_period = s$sleep_period)
  ct <- chronotype(sessions)
  cp <- composite_phase_deviation(sessions)
  cres <- rbind(cres, data.frame(case = cs, chronotype = ct, cpd = cp))
}
write.csv(cres, file.path(wd, "out_cpd.csv"), row.names = FALSE)
cat("R done\n")
