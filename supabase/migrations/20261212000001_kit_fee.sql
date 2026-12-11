-- Kit fee: a one-time fee head, like Admission and Annual charges.
-- Set the amount per class in the portal: Settings → Fee structure.
-- New admissions are billed it automatically in their admission month.
insert into fees.fee_heads (name, frequency, applies_to, discountable, sort)
select 'Kit Fee', 'one_time', 'all', false, 5
where not exists (select 1 from fees.fee_heads where name = 'Kit Fee');
