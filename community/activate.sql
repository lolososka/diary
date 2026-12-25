-- Run once in the Neon SQL editor. Replace the placeholder with the number visible on the owner's phone.
-- This operation cannot replace an administrator or join a different group.
WITH ticket AS (
  DELETE FROM diary_requests AS r USING diary_bootstrap AS b
  WHERE r.check_code = 'PAIRING_ID' AND r.group_key=b.group_key AND r.expires>now()
    AND NOT EXISTS(SELECT FROM diary_clubs WHERE setup_hash=b.setup_hash)
  RETURNING r.device,r.name,r.group_key,b.setup_hash
), team AS (
  INSERT INTO diary_clubs(label,group_key,setup_hash)
  SELECT group_key,group_key,setup_hash FROM ticket RETURNING id
)
INSERT INTO diary_members(club,name,device,owner)
SELECT team.id,ticket.name,ticket.device,true FROM ticket CROSS JOIN team
RETURNING owner;
