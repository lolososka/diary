-- Run in an empty TatNet Supabase Free database, as project owner in SQL Editor.
begin;
create schema if not exists diary_private;
revoke all on schema diary_private from public, anon, authenticated;
set local search_path = diary_private, pg_catalog;
create table if not exists clubs (
 id serial primary key, label text not null unique);
create table if not exists members (
 id serial primary key, club int references clubs not null, name text not null, device text not null unique,
 owner boolean not null default false, admin boolean not null default false, active boolean not null default true);
create unique index if not exists handles on members(club,lower(name)) where active;
create unique index if not exists campus_admin on members(admin) where admin;
create table if not exists requests (
 id serial primary key, name text not null, label text not null, device text not null unique,
 proof text not null unique, expires timestamptz not null default now()+interval '2 days');
create table if not exists invites (
 digest text primary key, club int references clubs not null, expires timestamptz not null default now()+interval '1 day');
create table if not exists messages (
 id serial primary key, club int references clubs not null, sender int references members not null,
 peer int references members, body text not null, sent timestamptz not null default now(),
 nonce text not null, unique(sender,nonce));
create index if not exists history on messages(club,id desc);
create table if not exists feedback (
 member int references members, teacher text not null, vote smallint not null check(vote in (-1,1)),
 primary key(member,teacher));
create index if not exists teachers on feedback(teacher);
create table if not exists counters (bucket text primary key, slot bigint not null, hits int not null);
revoke all on all tables in schema diary_private from public,anon,authenticated;
revoke all on all sequences in schema diary_private from public,anon,authenticated;
alter table clubs enable row level security;
alter table members enable row level security;
alter table requests enable row level security;
alter table invites enable row level security;
alter table messages enable row level security;
alter table feedback enable row level security;
alter table counters enable row level security;

-- Private helper. Only the database owner can bootstrap the first moderator.
create or replace function diary_private.admit(ticket integer, bootstrap boolean default false)
returns int language plpgsql set search_path=pg_catalog,diary_private as $$
declare r requests; team int; created boolean; uid int;
begin
 delete from requests where id=ticket and expires>now() returning * into strict r;
 insert into clubs(label) values(r.label) on conflict do nothing returning id into team;
 created:=found;
 if not created then select id into strict team from clubs where label=r.label; end if;
 insert into members(club,name,device,owner,admin) values(team,r.name,r.device,created or bootstrap,bootstrap)
   returning id into uid;
 return uid;
end $$;
create or replace function diary_private.activate(check_code text)
returns int language plpgsql set search_path=pg_catalog,diary_private as $$
declare ticket integer;
begin
 if exists(select from members where admin) then raise exception 'Already activated'; end if;
 select id into strict ticket from requests where proof=upper(check_code) for update;
 return admit(ticket,true);
end $$;
create or replace function diary_private.throttle(k text,maximum int)
returns boolean language sql set search_path=pg_catalog,diary_private as $$
 insert into counters as c values(k,floor(extract(epoch from now())/60)::bigint,1)
 on conflict(bucket) do update set slot=excluded.slot,
 hits=case when c.slot=excluded.slot then c.hits+1 else 1 end
 returning hits<=maximum
$$;
revoke all on all functions in schema diary_private from public,anon,authenticated;

create or replace function public.diary_v1(op text, payload jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,diary_private as $$
declare
 key_text text:=current_setting('request.headers',true)::jsonb->>'x-diary-device';
 dev text; u members; r requests; uname text; grp text; code text; target int; teacher_id text;
 mark int; body_text text; unique_id text; sent_id int; lo int; hi int; result jsonb; queue jsonb:='[]';
 bad constant jsonb:='{"error":400}'; denied constant jsonb:='{"error":401}';
 forbidden constant jsonb:='{"error":403}'; missing constant jsonb:='{"error":404}';
 busy constant jsonb:='{"error":429}';
begin
 if key_text is null or key_text !~ '^[A-Za-z0-9_-]{43}$' then return denied; end if;
 if payload is null or jsonb_typeof(payload)<>'object' or length(payload::text)>8192 then return bad; end if;
 dev:=encode(sha256(convert_to(key_text,'UTF8')),'hex');
 select * into u from members where device=dev;
 if u.id is null then
   if op='list' then
     select * into r from requests where device=dev and expires>now();
     if not found then return denied; end if;
     return jsonb_build_object('pending',true,'label',r.label,'proof',r.proof);
   end if;
   if op not in ('apply','join') or op is null then return denied; end if;
   if not throttle('signup',60) then return busy; end if;
   uname:=btrim(regexp_replace(payload->>'name','[[:space:]]+',' ','g'));
   if coalesce(length(uname),0) not between 1 and 32 or uname ~ U&'[[:cntrl:]\202A-\202E\2066-\2069]' then return bad; end if;
   delete from invites where expires<=now();
   delete from requests where expires<=now();
   if op='apply' then
     grp:=translate(upper(regexp_replace(payload->>'group','[[:space:]]','','g')),
        'абвгдеёжзийклмнопрстуфхцчшщъыьэюя‐‑‒–—−','АБВГДЕЁЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ------');
     if grp is null or grp collate "C" !~ '^[А-ЯЁA-Z0-9][А-ЯЁA-Z0-9.()/_-]{1,39}$' then return bad; end if;
     if (select count(*) from requests)>=500 then return busy; end if;
     insert into requests(name,label,device,proof) values(uname,grp,dev,upper(left(replace(gen_random_uuid()::text,'-',''),10)))
       on conflict(device) do update set id=excluded.id,name=excluded.name,label=excluded.label,proof=excluded.proof,expires=excluded.expires
       returning * into r;
     return jsonb_build_object('pending',true,'label',grp,'proof',r.proof);
   end if;
   code:=payload->>'code';
   delete from invites where digest=encode(sha256(convert_to(code,'UTF8')),'hex') and expires>now() returning club into target;
   if not found then return forbidden; end if;
   insert into members(club,name,device) values(target,uname,dev) returning id into sent_id;
   delete from requests where device=dev;
   return jsonb_build_object('id',sent_id);
 end if;
 if not u.active then return denied; end if;
 if op in ('join','apply') then return jsonb_build_object('id',u.id); end if;
 select label into grp from clubs where id=u.club;
 if op='list' then
   if u.owner then
     select coalesce(jsonb_agg(jsonb_build_object('id',q.id,'label',q.label,'name',q.name,'proof',q.proof,'first',c.id is null)
       order by q.id),'[]') into queue from requests q left join clubs c on c.label=q.label
       where (u.admin or q.label=grp) and q.expires>now();
   end if;
   return jsonb_build_object('id',u.id,'label',grp,'owner',u.owner,'admin',u.admin,'requests',queue,
     'members',(select jsonb_agg(jsonb_build_object('id',m.id,'name',m.name,'owner',m.owner) order by m.owner desc,lower(m.name))
       from members m where m.club=u.club and m.active));
 end if;
 if op in ('review','invite','remove') and not u.owner then return forbidden; end if;
 if op='review' then
   if jsonb_typeof(payload->'approve') is distinct from 'boolean' then return bad; end if;
   select * into r from requests where id=(payload->>'request')::int and (u.admin or label=grp) and expires>now() for update;
   if not found then return missing; end if;
   if (payload->>'approve')::boolean then perform admit(r.id); else delete from requests where id=r.id; end if;
   return '{"ok":true}';
 end if;
 if op='invite' then
   if not throttle('invite'||u.id,15) then return busy; end if;
   code:=translate(encode(substring(sha256(uuid_send(gen_random_uuid())||uuid_send(gen_random_uuid())) from 1 for 18),'base64'),'+/','-_');
   insert into invites(digest,club) values(encode(sha256(convert_to(code,'UTF8')),'hex'),u.club);
   return jsonb_build_object('code',code);
 end if;
 if op='remove' then
   update members set active=false where id=(payload->>'peer')::int and active and club=u.club and not owner;
   if not found then return missing; end if;
   return '{"ok":true}';
 end if;
 if op in ('rate','ratings') then
   teacher_id:=payload->>'teacher';
   if teacher_id is null or teacher_id !~ '^(teacher|prepod):-?[1-9][0-9]{0,9}$' then return bad; end if;
   if op='rate' then
     if not throttle('rate'||u.id,30) then return busy; end if;
     mark:=(payload->>'vote')::int;
     if mark is null or mark not in (-1,0,1) then return bad; end if;
     if mark=0 then delete from feedback where member=u.id and teacher=teacher_id;
     else insert into feedback values(u.id,teacher_id,mark) on conflict(member,teacher) do update set vote=excluded.vote;
     end if;
   end if;
   return (select jsonb_build_object('likes',count(*) filter(where vote=1),'dislikes',count(*) filter(where vote=-1),
     'mine',coalesce(max(vote) filter(where member=u.id),0)) from feedback f join members m on m.id=f.member
     where m.active and f.teacher=teacher_id);
 end if;
 if op not in ('messages','send') or op is null then return missing; end if;
 target:=(payload->>'peer')::int;
 if target is null or target<0 or target=u.id then return bad; end if;
 if target<>0 and not exists(select from members where id=target and club=u.club and active) then return missing; end if;
 if op='send' then
   if not throttle('send'||u.id,40) then return busy; end if;
   body_text:=btrim(payload->>'text',E' \t\n\r');
   unique_id:=payload->>'nonce';
   if coalesce(length(body_text),0) not between 1 and 1500 or body_text ~ U&'[\202A-\202E\2066-\2069]'
      or unique_id is null or unique_id !~ '^[a-f0-9]{32}$' then return bad; end if;
   insert into messages(club,sender,peer,body,nonce) values(u.club,u.id,nullif(target,0),body_text,unique_id)
     on conflict(sender,nonce) do nothing returning id into sent_id;
   if sent_id is null then
     select id into sent_id from messages where sender=u.id and nonce=unique_id and body=body_text and peer is not distinct from nullif(target,0);
     if not found then return '{"error":409}'; end if;
   end if;
   return jsonb_build_object('id',sent_id);
 end if;
 lo:=coalesce((payload->>'after')::int,0);
 hi:=coalesce((payload->>'before')::int,0);
 if lo<0 or hi<0 or (lo>0 and hi>0) then return bad; end if;
 with page as (select x.id,x.sender,x.body as text,x.sent,m.name from messages x join members m on x.sender=m.id
   where x.club=u.club and ((target=0 and x.peer is null) or (x.sender=u.id and x.peer=target) or (x.sender=target and x.peer=u.id))
   and x.id>lo and (hi=0 or x.id<hi) order by case when lo>0 then x.id else -x.id end limit 41)
 select jsonb_build_object('more',(select count(*) from page)>40,'items',coalesce(jsonb_agg(p order by p.id),'[]'))
 into result from (select * from page order by case when lo>0 then id else -id end limit 40) p;
 return result;
exception when unique_violation then return '{"error":409}';
 when invalid_text_representation or numeric_value_out_of_range then return bad;
end $$;
revoke all on function public.diary_v1(text,jsonb) from public,authenticated;
grant execute on function public.diary_v1(text,jsonb) to anon;
notify pgrst,'reload schema';
commit;
