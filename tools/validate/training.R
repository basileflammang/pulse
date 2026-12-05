# Reference run of ropensci/Athlytics' ACWR maths for tools/validate/training.mjs.
# Usage: Rscript tools/validate/training.R <in.json> <out.json>   (needs the zoo + jsonlite packages)
#
# calculate_ewma_loads() below is copied verbatim from ropensci/Athlytics R/calculate_acwr_ewma.R
# (commit 121d92c, MIT + file LICENSE, Copyright Zhiang He). The rolling variant reproduces the dplyr pipe in
# R/calculate_acwr.R (zoo::rollmean(k, fill = NA, align = "right"), acwr only when chronic > 0.01).
# The CRAN package itself is not installed here (it pulls lubridate/ggplot2 etc.); only these pure functions run.
suppressMessages({ library(zoo); library(jsonlite) })

calculate_ewma_loads <- function(loads, alpha_acute, alpha_chronic,
                                 smoothing_period) {
  n <- length(loads)
  acute_load <- rep(NA_real_, n)
  chronic_load <- rep(NA_real_, n)
  last_acute <- NA_real_
  last_chronic <- NA_real_

  for (i in seq_len(n)) {
    current_load <- loads[i]
    if (is.na(current_load)) {
      next
    }

    if (is.na(last_acute) || is.na(last_chronic)) {
      last_acute <- current_load
      last_chronic <- current_load
    } else {
      last_acute <- alpha_acute * current_load + (1 - alpha_acute) * last_acute
      last_chronic <- alpha_chronic * current_load + (1 - alpha_chronic) * last_chronic
    }

    acute_load[i] <- last_acute
    chronic_load[i] <- last_chronic
  }

  acwr <- ifelse(!is.na(chronic_load) & chronic_load > 0.01,
    acute_load / chronic_load,
    NA_real_
  )

  acwr_smooth <- zoo::rollmean(acwr, k = smoothing_period, align = "right", fill = NA)

  list(
    acute_load = acute_load,
    chronic_load = chronic_load,
    acwr = acwr,
    acwr_smooth = acwr_smooth
  )
}

args <- commandArgs(trailingOnly = TRUE)
inp <- fromJSON(args[1])
loads <- as.numeric(inp$loads)

# EWMA variant, Athlytics defaults: half-lives 3.5 / 14 days, smoothing 7
alpha_acute <- 1 - exp(-log(2) / 3.5)
alpha_chronic <- 1 - exp(-log(2) / 14)
ew <- calculate_ewma_loads(loads, alpha_acute, alpha_chronic, 7)

# Rolling variant, Athlytics defaults: acute 7, chronic 28, smoothing 7
acute <- zoo::rollmean(loads, k = 7, fill = NA, align = "right")
chronic <- zoo::rollmean(loads, k = 28, fill = NA, align = "right")
acwr <- ifelse(!is.na(chronic) & chronic > 0.01, acute / chronic, NA)
acwr <- as.numeric(acwr)
acwr_smooth <- zoo::rollmean(acwr, k = 7, align = "right", fill = NA)

out <- list(
  ewma = list(acute = ew$acute_load, chronic = ew$chronic_load, acwr = ew$acwr, acwr_smooth = ew$acwr_smooth),
  rolling = list(acute = acute, chronic = chronic, acwr = acwr, acwr_smooth = acwr_smooth)
)
write(toJSON(out, digits = NA, na = "null"), args[2])
