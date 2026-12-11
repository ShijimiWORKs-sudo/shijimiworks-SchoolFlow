Pod::Spec.new do |s|
  s.name = 'SchoolFlowCalendar'
  s.version = '0.1.0'
  s.summary = 'Minimal SchoolFlow on-device calendar bridge'
  s.description = 'Calendar selection, bounded duplicate queries, guarded mutations and OS form fallback.'
  s.license = { :type => 'Proprietary' }
  s.author = 'ShijimiWORKs'
  s.homepage = 'https://github.com/ShijimiWORKs-sudo/shijimiworks-SchoolFlow'
  s.platforms = { :ios => '16.4' }
  s.swift_version = '5.9'
  s.source = { :git => s.homepage }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'EventKit', 'EventKitUI'
  s.source_files = '**/*.{h,m,swift}'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
