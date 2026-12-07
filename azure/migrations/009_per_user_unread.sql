-- Per-user "unread" (admin hierarchy, step 4 leftover; plan §6 "Unread is per person").
--
-- Until now "read" was stored per contact (contacts.last_read_at), so one person
-- reading a message cleared it for everyone. From now on each login has its own
-- read time per contact (contact_reads). contacts.last_read_at stays as the
-- starting point for everyone (what had been read before this change) and is no
-- longer written.
--
-- unread_conversations(p_user):
--   p_user given -> the conversations that person has not read;
--   p_user null  -> the conversations nobody has read (the 10:00 reminder email).
-- With no argument it behaves like the old function, so code from before this
-- change keeps working until it is replaced. Safe to run twice.

create table if not exists public.contact_reads (
  user_id    uuid not null references public.crm_users (id) on delete cascade,
  contact_id uuid not null references public.contacts (id) on delete cascade,
  read_at    timestamp with time zone not null default now(),
  primary key (user_id, contact_id)
);

create index if not exists contact_reads_contact_idx on public.contact_reads (contact_id);

drop function if exists public.unread_conversations();

create or replace function public.unread_conversations(p_user uuid default null)
 returns table(contact_id uuid, unread_count bigint, last_message_at timestamp with time zone, last_message_text text, last_media_url text)
 language sql
 stable
as $function$
  select
    m.contact_id,
    count(*) as unread_count,
    max(m.sent_at) as last_message_at,
    (array_agg(m.message_text order by m.sent_at desc))[1] as last_message_text,
    (array_agg(m.media_url order by m.sent_at desc))[1] as last_media_url
  from public.whatsapp_messages m
  join public.contacts c
    on c.id = m.contact_id
   and c.deleted_at is null
  where m.direction = 'in'
    and m.deleted_at is null
    and m.sent_at > greatest(
      coalesce(c.last_read_at, '-infinity'::timestamptz),
      case
        when p_user is not null then coalesce(
          (select r.read_at from public.contact_reads r where r.contact_id = c.id and r.user_id = p_user),
          '-infinity'::timestamptz)
        else coalesce(
          (select max(r.read_at) from public.contact_reads r where r.contact_id = c.id),
          '-infinity'::timestamptz)
      end
    )
    and m.sent_at > coalesce(
      (
        select max(o.sent_at)
        from public.whatsapp_messages o
        where o.contact_id = c.id
          and o.direction = 'out'
          and o.deleted_at is null
      ),
      '-infinity'::timestamptz
    )
  group by m.contact_id
  order by max(m.sent_at) desc;
$function$;
