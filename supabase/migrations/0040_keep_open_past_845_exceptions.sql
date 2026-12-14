-- Superseded by 0041_exception_count_rollup.sql.
-- Open exceptions stay visible after the 845 to-date. KPI counts now come from the hourly rollup
-- so this file must not restore the old full-table count scan.
select 1;
