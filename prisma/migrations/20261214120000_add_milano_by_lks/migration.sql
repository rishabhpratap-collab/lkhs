-- Data migration: adds "Milano by LKS" (Airbnb listing 1831745418786570572).
-- Created INACTIVE, like the admin "New property" form: review it in
-- /admin/properties and switch it live there. Does nothing if a property with
-- the slug already exists.

DO $$
DECLARE
  pid TEXT := 'prop_milano_by_lks';
  photo_base TEXT := 'https://a0.muscache.com/im/pictures/hosting/Hosting-1831745418786570572/original/';
BEGIN
  IF EXISTS (SELECT 1 FROM "Property" WHERE "slug" = 'milano-by-lks') THEN
    RAISE NOTICE 'milano-by-lks already exists, skipping';
    RETURN;
  END IF;

  INSERT INTO "Property" (
    "id", "slug", "name", "tagline", "description", "locationArea", "city", "state", "addressLine",
    "propertyType", "status", "maxGuests", "bedrooms", "bathrooms", "beds", "basePrice", "cleaningFee",
    "updatedAt"
  ) VALUES (
    pid, 'milano-by-lks', 'Milano by LKS', 'Elegant 3BHK retreat with balcony',
    E'An elegant three-bedroom apartment near The Hub in Indore, with a private balcony and room for the whole group.\n\n'
    || E'Each of the three bedrooms has a king-size bed, and there''s a sofa bed in the living room. The kitchen is fully equipped, there''s a dedicated workspace and fast Wi-Fi, and a 60-inch smart TV with the usual streaming apps.\n\n'
    || E'Parking is on the premises, and guests can use the society swimming pool (subject to society rules and timings). Gardens including CJRM Ground are a five-minute walk away.\n\n'
    || 'Well suited to families, groups in town for a wedding, business travellers and longer stays.',
    'Scheme 113', 'Indore', 'Madhya Pradesh', 'Clifton Park, Scheme 113, Indore',
    'APARTMENT', 'INACTIVE', 16, 3, 3, 4, 7999, 0,
    CURRENT_TIMESTAMP
  );

  INSERT INTO "Unit" ("id", "propertyId", "name", "maxGuests", "bedrooms", "bathrooms", "beds")
  VALUES ('unit_milano_by_lks', pid, 'Whole apartment', 16, 3, 3, 4);

  INSERT INTO "PropertyImage" ("id", "propertyId", "url", "alt", "sortOrder", "isHero")
  SELECT 'img_milano_' || ord, pid, photo_base || file, alt, ord - 1, ord = 1
  FROM (VALUES
    (1, '63b8a203-2d96-4acd-9439-627c0769dfc2.png', 'Living room with sofa bed'),
    (2, 'dded50d5-bba2-4220-afd6-634e5f4cab43.png', 'Milano apartment'),
    (3, '21da918c-8952-4c36-bec6-845f0213fb7e.png', 'Milano apartment'),
    (4, '951cb302-944b-4d0d-94dc-6df5b8367c6f.png', 'Bedroom 2 with king bed'),
    (5, '9e7b5fda-750c-4857-8860-d2fad9103b2d.png', 'Milano apartment'),
    (6, 'e576acd0-77e9-44e7-a8ad-a001e8bde648.png', 'Bedroom 1 with king bed'),
    (7, '96c06375-4415-43a0-90af-efdabf54dedd.png', 'Bedroom 3 with king bed')
  ) AS p(ord, file, alt);

  -- Catalogue rows (name/icon/category from src/lib/property/amenities.ts);
  -- existing rows are left untouched.
  INSERT INTO "Amenity" ("id", "name", "icon", "category")
  SELECT 'amenity_milano_' || ord, name, icon, category::"AmenityCategory"
  FROM (VALUES
    (1, 'Kitchen', 'CookingPot', 'KITCHEN_DINING'),
    (2, 'Fridge', 'Refrigerator', 'KITCHEN_DINING'),
    (3, 'Wi-Fi', 'Wifi', 'INTERNET_OFFICE'),
    (4, 'Dedicated workspace', 'Laptop', 'INTERNET_OFFICE'),
    (5, 'Free parking on premises', 'CircleParking', 'PARKING_FACILITIES'),
    (6, 'Smart TV with Netflix and Prime Video', 'MonitorPlay', 'ENTERTAINMENT'),
    (7, 'Air conditioning', 'AirVent', 'HEATING_COOLING'),
    (8, 'Private patio or balcony', 'Trees', 'OUTDOOR'),
    (9, 'Pool', 'Waves', 'PARKING_FACILITIES'),
    (10, 'Pets allowed', 'PawPrint', 'SERVICES'),
    (11, 'Smoking allowed', 'Cigarette', 'SERVICES'),
    (12, 'Smoke alarm', 'AlarmSmoke', 'HOME_SAFETY'),
    (13, 'Carbon monoxide alarm', 'CircleAlert', 'HOME_SAFETY')
  ) AS a(ord, name, icon, category)
  ON CONFLICT ("name") DO NOTHING;

  INSERT INTO "PropertyAmenity" ("propertyId", "amenityId", "isUnavailable")
  SELECT pid, "id", "name" IN ('Smoke alarm', 'Carbon monoxide alarm')
  FROM "Amenity"
  WHERE "name" IN (
    'Kitchen', 'Fridge', 'Wi-Fi', 'Dedicated workspace', 'Free parking on premises',
    'Smart TV with Netflix and Prime Video', 'Air conditioning', 'Private patio or balcony', 'Pool',
    'Pets allowed', 'Smoking allowed', 'Smoke alarm', 'Carbon monoxide alarm'
  );

  INSERT INTO "ChannelProperty" ("id", "channelId", "propertyId", "externalListingId", "status")
  SELECT 'chprop_milano_' || lower("code"::text), "id", pid,
         CASE WHEN "code" = 'AIRBNB' THEN '1831745418786570572' END, 'CONNECTED'
  FROM "Channel"
  WHERE "code" IN ('WEBSITE', 'AIRBNB');

  INSERT INTO "AuditLog" ("id", "userName", "action", "entityType", "entityId", "summary")
  VALUES ('audit_milano_by_lks', 'Data migration', 'PROPERTY_CREATED', 'Property', pid,
          'Milano by LKS imported from Airbnb listing 1831745418786570572 (inactive until reviewed)');
END $$;
