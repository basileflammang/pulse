# Runs the ORIGINAL WearableDetection R code (github.com/mwgrassgreen/WearableDetection, MIT,
# Mishra et al. 2020 Nat Biomed Eng) on a heart-rate + steps CSV pair and dumps every intermediate
# so tools/validate/anomaly.mjs can compare the JS port (js/algos/anomaly.js) number-by-number.
#
# usage: R_LIBS=<lib with xts+zoo> Rscript anomaly.R <path/to/detection_fn.R> <hr.csv> <steps.csv> <outdir> [seed]
#   hr.csv    columns: ,user,datetime,heartrate   (datetime "YYYY-MM-DD HH:MM:SS")
#   steps.csv columns: ,user,datetime,steps       (one row per minute, "HH:MM:00")
args = commandArgs(trailingOnly = TRUE)
suppressMessages(library(xts))
source(args[1])
dir.hr = args[2]; dir.step = args[3]; out = args[4]
seed = ifelse(length(args) >= 5, as.integer(args[5]), 1)
dir.create(out, showWarnings = FALSE, recursive = TRUE)

t0 = Sys.time()
st = get.stats.fn(dir.hr, dir.step, start.day = NULL)
t1 = Sys.time()
if (is.null(st)) { writeLines("too_short=1", file.path(out, "R_meta.txt")); quit(save = "no") }

write.csv(data.frame(name = names(st$res.t), res = as.numeric(st$res.t)),
          file.path(out, "R_res.csv"), row.names = FALSE)
write.csv(data.frame(name = names(st$test.t), cusum = as.numeric(st$test.t), ind = as.numeric(st$test.t.ind),
                     pval = as.numeric(st$test.pval), thr = as.numeric(st$test.r.seq[names(st$test.t)])),
          file.path(out, "R_cusum.csv"), row.names = FALSE)
al = cusum.detection.fn("X", st$test.t, st$test.t.ind, st$test.pval, pval.thres = 0.01, max.hour = 24, dur.hour = 48)
write.csv(al, file.path(out, "R_alarms.csv"), row.names = FALSE)

# RHR-Diff rank scan. The permutation null is random, so we also export the critical value d and
# the null sample so the JS port can be run with the very same d.
res.t = st$res.t
timerange1 = "20160106 0000/20160106 2359"
min.nm = format(timeBasedSeq(timerange1), "%H:%M:%S"); hour.nm = min.nm[(1:length(min.nm)) %% 60 == 1]
nm.dum = seq(as.Date(names(res.t)[1]), as.Date(names(res.t)[length(res.t)]), by = 1)
nm.dum = paste(rep(nm.dum, each = 24), rep(hour.nm, length(nm.dum)), sep = " ")
n = length(nm.dum); Q = floor(log2(n))
set.seed(seed)
nul = crt.val.rank(n, Q, 0.05, 1000)
set.seed(seed)   # same seed -> rhr.diff.detection.fn draws the identical null internally
t2 = Sys.time()
off = rhr.diff.detection.fn("X", res.t, alpha = 0.05, B = 1000)
t3 = Sys.time()
write.csv(off, file.path(out, "R_rankscan.csv"), row.names = FALSE)
write.csv(data.frame(null = nul$test.null), file.path(out, "R_null.csv"), row.names = FALSE)
writeLines(c(sprintf("n=%d", n), sprintf("Q=%d", Q), sprintf("crit=%.8f", nul$crt.val),
             sprintf("stats_seconds=%.2f", as.numeric(t1 - t0, units = "secs")),
             sprintf("rankscan_seconds=%.2f", as.numeric(t3 - t2, units = "secs"))),
           file.path(out, "R_meta.txt"))
cat("done\n")
