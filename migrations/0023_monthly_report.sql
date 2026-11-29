-- The monthly report mailed to a partner's operations contact on the 1st: which month was sent
-- last (YYYY-MM, Turkey time), so each month goes once.
ALTER TABLE partner_notices ADD COLUMN monthly_mailed_for TEXT;
