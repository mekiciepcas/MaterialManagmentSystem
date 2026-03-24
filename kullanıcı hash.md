
Create user ----------------------
-----------------------------------------------------
cd "C:\Users\epc\Desktop\Material Managment System\backend"
node -e "const bcrypt=require('bcryptjs'); bcrypt.hash('YeniSifre123!',10).then(h=>console.log(h))"
------------------------- query
UPDATE mms.users
SET password_hash = 'bycript hash code'
WHERE username = 'username';

