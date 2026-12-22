Fixed a cross-instance work-watcher race where a late report or hung save could resurrect a stopped loop; added regression coverage for late reports, stop/re-arm races, and hung writes.
