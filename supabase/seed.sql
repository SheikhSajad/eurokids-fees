-- Starting fee structure for EuroKids Kreeri.
-- SAMPLE AMOUNTS — change them in the portal under Settings → Fee structure.

insert into public.classes (name, sort) values
  ('Playgroup', 1), ('Nursery', 2), ('Euro Junior', 3), ('Euro Senior', 4)
on conflict (name) do nothing;

insert into public.fee_heads (name, frequency, applies_to, discountable, sort) values
  ('Tuition Fee',    'monthly',  'all',       true,  1),
  ('Transport Fee',  'monthly',  'transport', false, 2),
  ('Admission Fee',  'one_time', 'all',       false, 3),
  ('Annual Charges', 'one_time', 'all',       false, 4)
on conflict (name) do nothing;

insert into public.class_fees (class_id, fee_head_id, amount)
select c.id, f.id,
       case f.name
         when 'Tuition Fee'    then case c.name when 'Playgroup' then 1500 when 'Nursery' then 1600 else 1800 end
         when 'Transport Fee'  then 700
         when 'Admission Fee'  then 3000
         when 'Annual Charges' then 2500
       end
from public.classes c cross join public.fee_heads f
on conflict do nothing;
